import fs from 'fs/promises';
import path from 'path';
import {
    detectPackageManager,
    detectProjectStructure,
    parsePackageJson,
    getReactNativeVersion,
    executeWithRetry,
    fileExists,
    readFileSafe,
    writeFileWithBackup,
    restoreFileFromBackup,
    cleanBuildDirectories,
    fullClean,
    findReactNativeApps,
    isMonorepo,
    type PackageManager,
    type ProjectStructure,
    type PackageJson,
} from './upgrader-utils';
import { getDiff } from './services';

// Types
export interface DiffFile {
    path: string;
    operation: 'added' | 'modified' | 'deleted';
    hunks: DiffHunk[];
    isBinary?: boolean;
}

export interface DiffHunk {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: string[];
}

export interface FileChange {
    path: string;
    status: 'success' | 'failed' | 'skipped';
    error?: string;
}

export interface CommandResult {
    command: string;
    success: boolean;
    output: string;
    error?: string;
    retries?: number;
}

export interface BreakingChange {
    module: string;
    description: string;
    impact?: string;
    migrationGuidance?: string;
    links?: string[];
    severity?: 'low' | 'medium' | 'high';
}

export interface UpgradeReport {
    summary: {
        totalSteps: number;
        succeeded: number;
        failed: number;
        warnings: number;
    };
    fileChanges: FileChange[];
    commandResults: CommandResult[];
    failures: Array<{
        type: string;
        message: string;
        recovery?: string;
    }>;
    webSearchResults?: Array<{
        module: string;
        query: string;
        results: string;
    }>;
    appliedFixes?: Array<{
        module: string;
        fix: string;
        success: boolean;
    }>;
    breakingChangesSummary?: string;
    nextSteps?: string[];
}

// DiffParser class
export class DiffParser {
    parse(diffText: string): DiffFile[] {
        const files: DiffFile[] = [];
        const lines = diffText.split('\n');
        let currentFile: DiffFile | null = null;
        let currentHunk: DiffHunk | null = null;
        let hunkLines: string[] = [];

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            
            if (!line) continue;

            // File header
            if (line.startsWith('diff --git')) {
                if (currentFile && currentHunk) {
                    currentHunk.lines = hunkLines;
                    currentFile.hunks.push(currentHunk);
                    hunkLines = [];
                }
                if (currentFile) {
                    files.push(currentFile);
                }

                const oldPath = line.match(/a\/(.+?)\s+b\//)?.[1];
                const newPath = line.match(/b\/(.+?)$/)?.[1];
                
                if (oldPath && newPath) {
                    const operation = oldPath === '/dev/null' ? 'added' :
                                    newPath === '/dev/null' ? 'deleted' : 'modified';
                    currentFile = {
                        path: newPath !== '/dev/null' ? newPath : oldPath,
                        operation,
                        hunks: [],
                    };
                }
            }
            // Binary file indicator
            else if (line.startsWith('Binary files')) {
                if (currentFile) {
                    currentFile.isBinary = true;
                }
            }
            // File mode change
            else if (line.startsWith('index') || line.startsWith('---') || line.startsWith('+++')) {
                // Skip these lines
                continue;
            }
            // Hunk header
            else if (line.startsWith('@@')) {
                if (currentFile && currentHunk) {
                    currentHunk.lines = hunkLines;
                    currentFile.hunks.push(currentHunk);
                    hunkLines = [];
                }

                const match = line.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
                if (match && currentFile && match[1] && match[3]) {
                    currentHunk = {
                        oldStart: parseInt(match[1], 10),
                        oldLines: parseInt(match[2] ?? '1', 10),
                        newStart: parseInt(match[3], 10),
                        newLines: parseInt(match[4] ?? '1', 10),
                        lines: [],
                    };
                }
            }
            // Hunk content
            else if (currentHunk && (line.startsWith(' ') || line.startsWith('-') || line.startsWith('+'))) {
                hunkLines.push(line);
            }
        }

        // Add last file and hunk
        if (currentFile) {
            if (currentHunk) {
                currentHunk.lines = hunkLines;
                currentFile.hunks.push(currentHunk);
            }
            files.push(currentFile);
        }

        return files;
    }
}

// FileUpdater class
export class FileUpdater {
    private changes: FileChange[] = [];
    private projectPath: string;

    constructor(projectPath: string) {
        this.projectPath = projectPath;
    }

    async applyDiff(diffFile: DiffFile): Promise<FileChange> {
        const filePath = path.join(this.projectPath, diffFile.path);

        try {
            if (diffFile.isBinary) {
                return {
                    path: diffFile.path,
                    status: 'skipped',
                    error: 'Binary file - manual update required',
                };
            }

            if (diffFile.operation === 'deleted') {
                if (await fileExists(filePath)) {
                    await fs.unlink(filePath);
                }
                return { path: diffFile.path, status: 'success' };
            }

            // Skip template files that shouldn't be created in existing projects
            if (diffFile.operation === 'added' && this.shouldSkipTemplateFile(diffFile.path)) {
                return {
                    path: diffFile.path,
                    status: 'skipped',
                    error: 'Template file - not creating in existing project',
                };
            }

            if (diffFile.operation === 'added') {
                // Skip template files and directories
                if (this.shouldSkipTemplateFile(diffFile.path)) {
                    return {
                        path: diffFile.path,
                        status: 'skipped',
                        error: 'Template file/directory - not creating in existing project',
                    };
                }
                
                // Only create if file doesn't exist (for config files, etc.)
                if (await fileExists(filePath)) {
                    // File already exists, treat as modification
                    await this.updateFileFromDiff(filePath, diffFile);
                } else {
                    await this.createFileFromDiff(filePath, diffFile);
                }
                return { path: diffFile.path, status: 'success' };
            }

            // Modified file
            if (await fileExists(filePath)) {
                await this.updateFileFromDiff(filePath, diffFile);
            } else {
                // File doesn't exist but diff says modified - might be a new file
                // Only create if it's not a template file
                if (!this.shouldSkipTemplateFile(diffFile.path)) {
                    await this.createFileFromDiff(filePath, diffFile);
                } else {
                    return {
                        path: diffFile.path,
                        status: 'skipped',
                        error: 'Template file - not creating in existing project',
                    };
                }
            }
            return { path: diffFile.path, status: 'success' };
        } catch (error) {
            const change: FileChange = {
                path: diffFile.path,
                status: 'failed',
                error: error instanceof Error ? error.message : String(error),
            };
            this.changes.push(change);
            return change;
        }
    }

    private shouldSkipTemplateFile(filePath: string): boolean {
        // Template files that shouldn't be created in existing projects
        const templateFiles = [
            'App.tsx',
            'App.ts',
            'App.jsx',
            'App.js',
            'index.js',
            'index.ts',
            'index.jsx',
            'index.tsx',
        ];
        
        // Template directories that shouldn't be created
        const templateDirs = [
            'RnDiffApp',
            'RnDiffApp.xcodeproj',
            'RnDiffApp.xcworkspace',
        ];
        
        const fileName = path.basename(filePath);
        const normalizedPath = filePath.replace(/\\/g, '/');
        
        // Check if it's a template file by name
        if (templateFiles.includes(fileName)) {
            return true;
        }
        
        // Check if path contains template directory
        for (const templateDir of templateDirs) {
            if (normalizedPath.includes(templateDir)) {
                return true;
            }
        }
        
        // Skip any files in template app directories (RnDiffApp/...)
        if (normalizedPath.includes('RnDiffApp/') || normalizedPath.startsWith('RnDiffApp')) {
            return true;
        }
        
        return false;
    }

    private async createFileFromDiff(filePath: string, diffFile: DiffFile): Promise<void> {
        // Double-check we're not creating template files
        if (this.shouldSkipTemplateFile(filePath)) {
            return; // Silently skip
        }
        
        const dir = path.dirname(filePath);
        // Only create directory if it's not a template directory
        if (!this.shouldSkipTemplateFile(dir)) {
            await fs.mkdir(dir, { recursive: true });
        } else {
            return; // Skip creating template directories
        }

        const lines: string[] = [];
        for (const hunk of diffFile.hunks) {
            for (const line of hunk.lines) {
                if (line.startsWith('+')) {
                    lines.push(line.substring(1));
                }
            }
        }

        await fs.writeFile(filePath, lines.join('\n'), 'utf-8');
    }

    private async updateFileFromDiff(filePath: string, diffFile: DiffFile): Promise<void> {
        if (!(await fileExists(filePath))) {
            await this.createFileFromDiff(filePath, diffFile);
            return;
        }

        const originalContent = await fs.readFile(filePath, 'utf-8');
        const originalLines = originalContent.split('\n');
        const newLines: string[] = [];
        let currentLine = 0;

        // Create backup
        await writeFileWithBackup(filePath, originalContent);

        for (const hunk of diffFile.hunks) {
            // Add lines before hunk
            while (currentLine < hunk.oldStart - 1) {
                newLines.push(originalLines[currentLine] || '');
                currentLine++;
            }

            // Apply hunk changes
            for (const line of hunk.lines) {
                if (line.startsWith(' ')) {
                    // Context line - keep original
                    newLines.push(originalLines[currentLine] || '');
                    currentLine++;
                } else if (line.startsWith('-')) {
                    // Remove line
                    currentLine++;
                } else if (line.startsWith('+')) {
                    // Add line
                    newLines.push(line.substring(1));
                }
            }
        }

        // Add remaining lines
        while (currentLine < originalLines.length) {
            newLines.push(originalLines[currentLine] || '');
            currentLine++;
        }

        await fs.writeFile(filePath, newLines.join('\n'), 'utf-8');
    }

    getChanges(): FileChange[] {
        return this.changes;
    }
}

// CommandExecutor class
export class CommandExecutor {
    private results: CommandResult[] = [];
    private projectPath: string;
    private packageManager: PackageManager;

    constructor(projectPath: string, packageManager: PackageManager) {
        this.projectPath = projectPath;
        this.packageManager = packageManager;
    }

    async execute(
        command: string,
        options: { cwd?: string; maxRetries?: number } = {}
    ): Promise<CommandResult> {
        const { cwd = this.projectPath, maxRetries = 3 } = options;
        let retries = 0;

        const result = await executeWithRetry(command, {
            cwd,
            maxRetries,
            onRetry: (attempt) => {
                retries = attempt;
            },
        });

        const commandResult: CommandResult = {
            command,
            success: result.success,
            output: result.output,
            error: result.error,
            retries,
        };

        this.results.push(commandResult);
        return commandResult;
    }

    async installDependencies(): Promise<CommandResult> {
        const installCommands: Record<PackageManager, string> = {
            npm: 'npm install',
            yarn: 'yarn install',
            pnpm: 'pnpm install',
            bun: 'bun install',
        };

        return this.execute(installCommands[this.packageManager]);
    }

    async podInstall(iosPath: string): Promise<CommandResult> {
        return this.execute('pod install', { cwd: iosPath, maxRetries: 2 });
    }

    async gradleWrapper(androidPath: string, gradleVersion: string, distributionType: string = 'all'): Promise<CommandResult> {
        const command = `./gradlew wrapper --gradle-version ${gradleVersion} --distribution-type ${distributionType}`;
        return this.execute(command, { cwd: androidPath });
    }

    getResults(): CommandResult[] {
        return this.results;
    }
}

// ErrorAnalyzer class
export class ErrorAnalyzer {
    private breakingChanges: BreakingChange[] = [];
    private searchResults: Array<{ module: string; query: string; results: string }> = [];

    async analyzeError(
        errorOutput: string,
        fromVersion: string,
        toVersion: string,
        webSearchFn?: (query: string) => Promise<string>
    ): Promise<{
        module?: string;
        errorType?: string;
        solutions?: string[];
        breakingChanges?: BreakingChange[];
    }> {
        // Extract native module name from error
        const moduleMatch = errorOutput.match(/(?:@?[\w-]+\/)?[\w-]+/g);
        const possibleModules = moduleMatch || [];

        // Extract error type
        const errorType = this.extractErrorType(errorOutput);

        // Find most likely module
        const module = this.identifyModule(errorOutput, possibleModules);

        if (!module) {
            return { errorType };
        }

        // Perform web search if function provided
        if (webSearchFn) {
            const queries = [
                `"${module}" "${toVersion}" build error "${errorType}"`,
                `"${module}" upgrade "${fromVersion}" "${toVersion}"`,
                `"${module}" "${toVersion}" breaking changes`,
            ];

            for (const query of queries) {
                try {
                    const results = await webSearchFn(query);
                    this.searchResults.push({ module, query, results });

                    // Extract breaking changes from results
                    const breakingChanges = this.extractBreakingChanges(results, module, fromVersion, toVersion);
                    this.breakingChanges.push(...breakingChanges);

                    // Extract solutions
                    const solutions = this.extractSolutions(results);
                    if (solutions.length > 0) {
                        return { module, errorType, solutions, breakingChanges };
                    }
                } catch (error) {
                    // Continue with next query
                }
            }
        }

        return { module, errorType };
    }

    private extractErrorType(errorOutput: string): string {
        if (errorOutput.includes('compilation')) return 'compilation';
        if (errorOutput.includes('linking')) return 'linking';
        if (errorOutput.includes('configuration')) return 'configuration';
        if (errorOutput.includes('not found')) return 'missing';
        return 'unknown';
    }

    private identifyModule(errorOutput: string, possibleModules: string[]): string | undefined {
        // Look for common native module patterns
        const nativeModulePatterns = [
            /(@?[\w-]+\/)?react-native-[\w-]+/g,
            /(@?[\w-]+\/)?@[\w-]+\/[\w-]+/g,
        ];

        for (const pattern of nativeModulePatterns) {
            const matches = errorOutput.match(pattern);
            if (matches && matches.length > 0) {
                return matches[0];
            }
        }

        // Return first possible module if any
        return possibleModules.find(m => m.includes('react-native') || m.startsWith('@'));
    }

    private extractBreakingChanges(
        searchResults: string,
        module: string,
        fromVersion: string,
        toVersion: string
    ): BreakingChange[] {
        const breakingChanges: BreakingChange[] = [];
        const lines = searchResults.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i]?.toLowerCase() || '';
            if (line.includes('breaking') || line.includes('breaking change')) {
                // Try to extract description from surrounding lines
                const description = this.extractDescription(lines, i);
                breakingChanges.push({
                    module,
                    description,
                    severity: this.assessSeverity(description),
                });
            }
        }

        return breakingChanges;
    }

    private extractDescription(lines: string[], index: number): string {
        const contextLines = 3;
        const start = Math.max(0, index - contextLines);
        const end = Math.min(lines.length, index + contextLines);
        return lines.slice(start, end).join(' ').substring(0, 500);
    }

    private assessSeverity(description: string): 'low' | 'medium' | 'high' {
        const lower = description.toLowerCase();
        if (lower.includes('critical') || lower.includes('major')) return 'high';
        if (lower.includes('minor') || lower.includes('deprecated')) return 'low';
        return 'medium';
    }

    private extractSolutions(searchResults: string): string[] {
        const solutions: string[] = [];
        const lines = searchResults.split('\n');

        for (const line of lines) {
            if (line.includes('npm install') || line.includes('yarn add') || line.includes('pod install')) {
                solutions.push(line.trim());
            }
        }

        return solutions;
    }

    getBreakingChanges(): BreakingChange[] {
        return this.breakingChanges;
    }

    getSearchResults(): Array<{ module: string; query: string; results: string }> {
        return this.searchResults;
    }
}

// BreakingChangesSummarizer class
export class BreakingChangesSummarizer {
    generateSummary(breakingChanges: BreakingChange[]): string {
        if (breakingChanges.length === 0) {
            return 'No breaking changes detected during the upgrade process.';
        }

        const grouped = this.groupByModule(breakingChanges);
        let summary = `# Breaking Changes Summary\n\n`;
        summary += `Found ${breakingChanges.length} breaking change(s) across ${grouped.size} native module(s).\n\n`;

        for (const [module, changes] of grouped.entries()) {
            summary += `## ${module}\n\n`;
            for (const change of changes) {
                summary += `### ${change.severity?.toUpperCase() || 'UNKNOWN'} Severity\n\n`;
                summary += `${change.description}\n\n`;
                if (change.impact) {
                    summary += `**Impact:** ${change.impact}\n\n`;
                }
                if (change.migrationGuidance) {
                    summary += `**Migration:** ${change.migrationGuidance}\n\n`;
                }
                if (change.links && change.links.length > 0) {
                    summary += `**Links:**\n`;
                    for (const link of change.links) {
                        summary += `- ${link}\n`;
                    }
                    summary += `\n`;
                }
            }
        }

        return summary;
    }

    private groupByModule(breakingChanges: BreakingChange[]): Map<string, BreakingChange[]> {
        const grouped = new Map<string, BreakingChange[]>();
        for (const change of breakingChanges) {
            const module = change.module || 'Unknown';
            if (!grouped.has(module)) {
                grouped.set(module, []);
            }
            grouped.get(module)!.push(change);
        }
        return grouped;
    }
}

// FailureTracker class
export class FailureTracker {
    private failures: Array<{ type: string; message: string; recovery?: string }> = [];

    addFailure(type: string, message: string, recovery?: string): void {
        this.failures.push({ type, message, recovery });
    }

    getFailures(): Array<{ type: string; message: string; recovery?: string }> {
        return this.failures;
    }

    hasFailures(): boolean {
        return this.failures.length > 0;
    }
}

// UpgradeEngine class
export class UpgradeEngine {
    private projectPath: string;
    private fromVersion: string;
    private toVersion: string;
    private packageManager!: PackageManager;
    private projectStructure!: ProjectStructure;
    private diffParser: DiffParser;
    private fileUpdater: FileUpdater;
    private commandExecutor: CommandExecutor;
    private errorAnalyzer: ErrorAnalyzer;
    private breakingChangesSummarizer: BreakingChangesSummarizer;
    private failureTracker: FailureTracker;
    private webSearchFn?: (query: string) => Promise<string>;

    constructor(
        projectPath: string,
        fromVersion: string,
        toVersion: string,
        webSearchFn?: (query: string) => Promise<string>
    ) {
        this.projectPath = projectPath;
        this.fromVersion = fromVersion;
        this.toVersion = toVersion;
        this.diffParser = new DiffParser();
        this.fileUpdater = new FileUpdater(projectPath);
        this.commandExecutor = new CommandExecutor(projectPath, 'npm'); // Will be updated
        this.errorAnalyzer = new ErrorAnalyzer();
        this.breakingChangesSummarizer = new BreakingChangesSummarizer();
        this.failureTracker = new FailureTracker();
        this.webSearchFn = webSearchFn;
    }

    async execute(): Promise<UpgradeReport> {
        try {
            // Check if this is a monorepo
            const isMono = await isMonorepo(this.projectPath);
            
            if (isMono) {
                // Handle monorepo - upgrade all React Native apps
                return await this.executeMonorepoUpgrade();
            } else {
                // Single project upgrade
                return await this.executeSingleProjectUpgrade();
            }
        } catch (error) {
            return this.generateErrorReport(error instanceof Error ? error : new Error(String(error)));
        }
    }

    private async executeMonorepoUpgrade(): Promise<UpgradeReport> {
        const apps = await findReactNativeApps(this.projectPath);
        
        if (apps.length === 0) {
            throw new Error('No React Native apps found in monorepo');
        }

        const allFileChanges: FileChange[] = [];
        const allCommandResults: CommandResult[] = [];
        const allFailures: Array<{ type: string; message: string; recovery?: string }> = [];
        const allWebSearchResults: Array<{ module: string; query: string; results: string }> = [];
        const allAppliedFixes: Array<{ module: string; fix: string; success: boolean }> = [];
        let overallBuildSuccess = true;
        let breakingChangesSummary = '';

        // Upgrade each app
        for (const appPath of apps) {
            try {
                // Create a new engine for this app
                const appEngine = new UpgradeEngine(
                    appPath,
                    this.fromVersion,
                    this.toVersion,
                    this.webSearchFn
                );
                
                const appReport = await appEngine.execute();
                
                // Aggregate results
                allFileChanges.push(...appReport.fileChanges);
                allCommandResults.push(...appReport.commandResults);
                allFailures.push(...appReport.failures);
                if (appReport.webSearchResults) {
                    allWebSearchResults.push(...appReport.webSearchResults);
                }
                if (appReport.appliedFixes) {
                    allAppliedFixes.push(...appReport.appliedFixes);
                }
                
                // Build success is false if any app fails
                if (appReport.summary.failed > 0) {
                    overallBuildSuccess = false;
                }
                
                // Combine breaking changes
                if (appReport.breakingChangesSummary) {
                    breakingChangesSummary += `\n## App: ${appPath}\n\n${appReport.breakingChangesSummary}\n\n`;
                }
            } catch (error) {
                allFailures.push({
                    type: 'monorepo_app_upgrade',
                    message: `Failed to upgrade app at ${appPath}: ${error instanceof Error ? error.message : String(error)}`,
                });
                overallBuildSuccess = false;
            }
        }

        // Generate combined report
        const totalSteps = allFileChanges.length + allCommandResults.length;
        const succeeded = allFileChanges.filter(c => c.status === 'success').length;
        const failed = allFileChanges.filter(c => c.status === 'failed').length;
        const warnings = allFileChanges.filter(c => c.status === 'skipped').length;

        return {
            summary: {
                totalSteps,
                succeeded,
                failed,
                warnings,
            },
            fileChanges: allFileChanges,
            commandResults: allCommandResults,
            failures: allFailures,
            webSearchResults: allWebSearchResults.length > 0 ? allWebSearchResults : undefined,
            appliedFixes: allAppliedFixes.length > 0 ? allAppliedFixes : undefined,
            breakingChangesSummary: breakingChangesSummary || undefined,
            nextSteps: this.generateNextSteps(),
        };
    }

    private async executeSingleProjectUpgrade(): Promise<UpgradeReport> {
        // Phase 1: Discovery & Validation
        await this.discoverProject();

        // Phase 2: Get and parse diff
        const diffText = await getDiff(this.fromVersion, this.toVersion);
        if (!diffText || diffText.trim().length === 0) {
            throw new Error('Empty diff - cannot proceed with upgrade');
        }

        const diffFiles = this.diffParser.parse(diffText);

        // Phase 3: Update files
        const fileChanges: FileChange[] = [];
        for (const diffFile of diffFiles) {
            const change = await this.fileUpdater.applyDiff(diffFile);
            fileChanges.push(change);
        }

        // Phase 4: Install dependencies
        const installResult = await this.commandExecutor.installDependencies();
        if (!installResult.success) {
            this.failureTracker.addFailure(
                'dependency_installation',
                installResult.error || 'Failed to install dependencies',
                'Try running the install command manually'
            );
        }

        // Phase 5: Setup native builds
        await this.setupNativeBuilds();

        // Phase 6: Verify builds
        const buildSuccess = await this.verifyBuilds();

        // Phase 7: Generate report
        const report = this.generateReport(fileChanges, buildSuccess);

        return report;
    }

    private async discoverProject(): Promise<void> {
        this.packageManager = await detectPackageManager(this.projectPath);
        this.projectStructure = await detectProjectStructure(this.projectPath);
        this.commandExecutor = new CommandExecutor(this.projectPath, this.packageManager);
    }

    private async setupNativeBuilds(): Promise<void> {
        if (this.projectStructure.iosPath) {
            // Clean iOS pods
            try {
                await fs.rm(path.join(this.projectStructure.iosPath, 'Pods'), { recursive: true, force: true });
                await fs.unlink(path.join(this.projectStructure.iosPath, 'Podfile.lock')).catch(() => {});
            } catch {
                // Ignore errors
            }

            const podResult = await this.commandExecutor.podInstall(this.projectStructure.iosPath);
            if (!podResult.success) {
                this.failureTracker.addFailure(
                    'ios_pod_install',
                    podResult.error || 'Failed to install pods',
                    'Run "pod install" manually in the ios directory'
                );
            }
        }

        if (this.projectStructure.androidPath) {
            // Extract gradle version from diff if available (simplified - would need actual parsing)
            // For now, skip gradle wrapper update
        }
    }

    private async verifyBuilds(): Promise<boolean> {
        // Attempt builds with retry logic
        let buildSuccess = true; // Assume success unless we detect failures
        let attempts = 0;
        const maxAttempts = 3;
        const buildResults: { platform: string; success: boolean }[] = [];

        while (attempts < maxAttempts) {
            attempts++;
            let attemptSuccess = true;

            // Try iOS build if available
            if (this.projectStructure.iosPath) {
                try {
                    const iosBuildResult = await this.commandExecutor.execute(
                        'xcodebuild -workspace ios/*.xcworkspace -scheme * -configuration Debug -sdk iphonesimulator 2>&1 || true',
                        { cwd: this.projectStructure.iosPath }
                    );

                    const iosSuccess = iosBuildResult.success && !iosBuildResult.output.includes('error:');
                    buildResults.push({ platform: 'iOS', success: iosSuccess });
                    
                    if (!iosSuccess && this.webSearchFn) {
                        // Analyze error and search for solutions
                        const analysis = await this.errorAnalyzer.analyzeError(
                            iosBuildResult.error || iosBuildResult.output,
                            this.fromVersion,
                            this.toVersion,
                            this.webSearchFn
                        );

                        if (analysis.solutions && analysis.solutions.length > 0) {
                            // Apply solutions (simplified - would need actual implementation)
                            // For now, we continue even if solutions are found
                        }
                        
                        attemptSuccess = attemptSuccess && false;
                    } else if (!iosSuccess) {
                        attemptSuccess = false;
                    }
                } catch {
                    // Build command not available or failed - continue
                    attemptSuccess = false;
                }
            }

            // Try Android build if available
            if (this.projectStructure.androidPath) {
                try {
                    const androidBuildResult = await this.commandExecutor.execute(
                        './gradlew assembleDebug 2>&1 || true',
                        { cwd: this.projectStructure.androidPath }
                    );

                    const androidSuccess = androidBuildResult.success && !androidBuildResult.output.includes('FAILED');
                    buildResults.push({ platform: 'Android', success: androidSuccess });

                    if (!androidSuccess && this.webSearchFn) {
                        // Analyze error and search for solutions
                        const analysis = await this.errorAnalyzer.analyzeError(
                            androidBuildResult.error || androidBuildResult.output,
                            this.fromVersion,
                            this.toVersion,
                            this.webSearchFn
                        );

                        if (analysis.solutions && analysis.solutions.length > 0) {
                            // Apply solutions (simplified - would need actual implementation)
                            // For now, we continue even if solutions are found
                        }
                        
                        attemptSuccess = attemptSuccess && false;
                    } else if (!androidSuccess) {
                        attemptSuccess = false;
                    }
                } catch {
                    // Build command not available or failed - continue
                    attemptSuccess = false;
                }
            }

            // If all builds succeeded, we're done
            if (attemptSuccess) {
                buildSuccess = true;
                break;
            }

            // If we have more attempts, clean and retry
            if (attempts < maxAttempts) {
                await cleanBuildDirectories(this.projectStructure);
                if (attempts === maxAttempts - 1) {
                    await fullClean(this.projectPath, this.projectStructure);
                    await this.commandExecutor.installDependencies();
                }
            } else {
                buildSuccess = false;
            }
        }

        // If no builds were attempted (no iOS/Android folders), consider it successful
        if (buildResults.length === 0) {
            buildSuccess = true;
        }

        return buildSuccess;
    }

    private generateReport(fileChanges: FileChange[], buildSuccess: boolean): UpgradeReport {
        const succeeded = fileChanges.filter(c => c.status === 'success').length;
        const failed = fileChanges.filter(c => c.status === 'failed').length;
        const warnings = fileChanges.filter(c => c.status === 'skipped').length;

        const report: UpgradeReport = {
            summary: {
                totalSteps: fileChanges.length + this.commandExecutor.getResults().length,
                succeeded,
                failed,
                warnings,
            },
            fileChanges,
            commandResults: this.commandExecutor.getResults(),
            failures: this.failureTracker.getFailures(),
            webSearchResults: this.errorAnalyzer.getSearchResults(),
            nextSteps: this.generateNextSteps(),
        };

        // Add breaking changes summary if build was successful
        if (buildSuccess) {
            const breakingChanges = this.errorAnalyzer.getBreakingChanges();
            if (breakingChanges.length > 0) {
                report.breakingChangesSummary = this.breakingChangesSummarizer.generateSummary(breakingChanges);
            }
        }

        return report;
    }

    private generateErrorReport(error: Error): UpgradeReport {
        return {
            summary: {
                totalSteps: 0,
                succeeded: 0,
                failed: 1,
                warnings: 0,
            },
            fileChanges: [],
            commandResults: [],
            failures: [{
                type: 'upgrade_error',
                message: error.message,
            }],
            nextSteps: ['Review the error message and try again'],
        };
    }

    private generateNextSteps(): string[] {
        const steps: string[] = [];

        if (this.failureTracker.hasFailures()) {
            steps.push('Review and resolve the failures listed above');
        }

        if (this.projectStructure.hasIOS) {
            steps.push('For iOS: Run "pod install" in the ios directory if not already done');
        }

        if (this.projectStructure.hasAndroid) {
            steps.push('For Android: Ensure Gradle wrapper is updated if needed');
        }

        steps.push('Test your application thoroughly after the upgrade');

        return steps;
    }
}
