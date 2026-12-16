import fs from 'fs/promises';
import path from 'path';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

export type PackageManager = 'npm' | 'yarn' | 'pnpm' | 'bun';

export interface ProjectStructure {
    hasIOS: boolean;
    hasAndroid: boolean;
    packageJsonPath: string;
    iosPath?: string;
    androidPath?: string;
}

export interface PackageJson {
    name?: string;
    version?: string;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
}

/**
 * Detect the package manager used in the project
 */
export async function detectPackageManager(projectPath: string): Promise<PackageManager> {
    const lockFiles = {
        'package-lock.json': 'npm',
        'yarn.lock': 'yarn',
        'pnpm-lock.yaml': 'pnpm',
        'bun.lockb': 'bun',
    };

    for (const [lockFile, manager] of Object.entries(lockFiles)) {
        try {
            await fs.access(path.join(projectPath, lockFile));
            return manager as PackageManager;
        } catch {
            // File doesn't exist, continue
        }
    }

    // Default to npm if no lock file found
    return 'npm';
}

/**
 * Detect project structure (iOS/Android folders, package.json location)
 */
export async function detectProjectStructure(projectPath: string): Promise<ProjectStructure> {
    const iosPath = path.join(projectPath, 'ios');
    const androidPath = path.join(projectPath, 'android');
    const packageJsonPath = path.join(projectPath, 'package.json');

    const [hasIOS, hasAndroid, hasPackageJson] = await Promise.all([
        fs.access(iosPath).then(() => true).catch(() => false),
        fs.access(androidPath).then(() => true).catch(() => false),
        fs.access(packageJsonPath).then(() => true).catch(() => false),
    ]);

    if (!hasPackageJson) {
        throw new Error(`package.json not found in ${projectPath}`);
    }

    return {
        hasIOS,
        hasAndroid,
        packageJsonPath,
        iosPath: hasIOS ? iosPath : undefined,
        androidPath: hasAndroid ? androidPath : undefined,
    };
}

/**
 * Parse and validate package.json
 */
export async function parsePackageJson(projectPath: string): Promise<PackageJson> {
    const packageJsonPath = path.join(projectPath, 'package.json');
    const content = await fs.readFile(packageJsonPath, 'utf-8');
    return JSON.parse(content) as PackageJson;
}

/**
 * Get React Native version from package.json
 */
export async function getReactNativeVersion(projectPath: string): Promise<string | null> {
    try {
        const packageJson = await parsePackageJson(projectPath);
        return packageJson.dependencies?.['react-native'] || 
               packageJson.devDependencies?.['react-native'] || 
               null;
    } catch {
        return null;
    }
}

/**
 * Check if a path is a React Native project
 */
export async function isReactNativeProject(projectPath: string): Promise<boolean> {
    try {
        const rnVersion = await getReactNativeVersion(projectPath);
        return rnVersion !== null;
    } catch {
        return false;
    }
}

/**
 * Detect if project is a monorepo and find all React Native apps
 */
export async function findReactNativeApps(rootPath: string): Promise<string[]> {
    const apps: string[] = [];
    
    // Check root directory first
    if (await isReactNativeProject(rootPath)) {
        apps.push(rootPath);
    }
    
    // Check common monorepo structures
    const commonPatterns = [
        'packages/*',
        'apps/*',
        'packages/*/apps/*',
        'workspaces/*',
    ];
    
    // Look for package.json files in subdirectories
    async function scanDirectory(dir: string, depth: number = 0): Promise<void> {
        if (depth > 3) return; // Limit depth to avoid scanning too deep
        
        try {
            const entries = await fs.readdir(dir, { withFileTypes: true });
            
            for (const entry of entries) {
                // Skip node_modules and other common ignore directories
                if (entry.name.startsWith('.') || 
                    entry.name === 'node_modules' ||
                    entry.name === 'build' ||
                    entry.name === 'dist') {
                    continue;
                }
                
                const fullPath = path.join(dir, entry.name);
                
                if (entry.isDirectory()) {
                    // Check if this directory is a React Native project
                    if (await isReactNativeProject(fullPath)) {
                        // Avoid duplicates
                        if (!apps.includes(fullPath)) {
                            apps.push(fullPath);
                        }
                    } else {
                        // Continue scanning
                        await scanDirectory(fullPath, depth + 1);
                    }
                }
            }
        } catch {
            // Ignore errors when scanning
        }
    }
    
    await scanDirectory(rootPath);
    
    return apps;
}

/**
 * Check if project is a monorepo
 */
export async function isMonorepo(rootPath: string): Promise<boolean> {
    const packageJson = await parsePackageJson(rootPath).catch(() => null);
    if (!packageJson) return false;
    
    // Check for workspaces field (npm/yarn/pnpm)
    if (packageJson.workspaces) return true;
    
    // Check for pnpm-workspace.yaml
    try {
        await fs.access(path.join(rootPath, 'pnpm-workspace.yaml'));
        return true;
    } catch {
        // Not a pnpm workspace
    }
    
    // Check for lerna.json
    try {
        await fs.access(path.join(rootPath, 'lerna.json'));
        return true;
    } catch {
        // Not a lerna monorepo
    }
    
    // Check if there are multiple React Native apps
    const apps = await findReactNativeApps(rootPath);
    return apps.length > 1;
}

/**
 * Execute command with retry logic
 */
export async function executeWithRetry(
    command: string,
    options: {
        cwd?: string;
        maxRetries?: number;
        retryDelay?: number;
        onRetry?: (attempt: number, error: Error) => void;
    } = {}
): Promise<{ success: boolean; output: string; error?: string }> {
    const { cwd, maxRetries = 3, retryDelay = 1000, onRetry } = options;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const { stdout, stderr } = await execAsync(command, { cwd });
            return {
                success: true,
                output: stdout || stderr || '',
            };
        } catch (error) {
            lastError = error as Error;
            if (onRetry) {
                onRetry(attempt, lastError);
            }
            if (attempt < maxRetries) {
                await new Promise(resolve => setTimeout(resolve, retryDelay * attempt));
            }
        }
    }

    return {
        success: false,
        output: '',
        error: lastError?.message || 'Unknown error',
    };
}

/**
 * Check if a file exists
 */
export async function fileExists(filePath: string): Promise<boolean> {
    try {
        await fs.access(filePath);
        return true;
    } catch {
        return false;
    }
}

/**
 * Read file safely
 */
export async function readFileSafe(filePath: string): Promise<string | null> {
    try {
        return await fs.readFile(filePath, 'utf-8');
    } catch {
        return null;
    }
}

/**
 * Write file safely with backup
 */
export async function writeFileWithBackup(filePath: string, content: string): Promise<void> {
    const backupPath = `${filePath}.backup`;
    
    // Create backup if file exists
    if (await fileExists(filePath)) {
        const originalContent = await fs.readFile(filePath, 'utf-8');
        await fs.writeFile(backupPath, originalContent, 'utf-8');
    }

    // Write new content
    await fs.writeFile(filePath, content, 'utf-8');
}

/**
 * Restore file from backup
 */
export async function restoreFileFromBackup(filePath: string): Promise<boolean> {
    const backupPath = `${filePath}.backup`;
    
    if (await fileExists(backupPath)) {
        const backupContent = await fs.readFile(backupPath, 'utf-8');
        await fs.writeFile(filePath, backupContent, 'utf-8');
        await fs.unlink(backupPath);
        return true;
    }
    
    return false;
}

/**
 * Clean build directories
 */
export async function cleanBuildDirectories(projectStructure: ProjectStructure): Promise<void> {
    const cleanTasks: Promise<void>[] = [];

    // Clean iOS build
    if (projectStructure.iosPath) {
        const iosBuildPath = path.join(projectStructure.iosPath, 'build');
        const iosPodsPath = path.join(projectStructure.iosPath, 'Pods');
        const podfileLockPath = path.join(projectStructure.iosPath, 'Podfile.lock');
        
        cleanTasks.push(
            fs.rm(iosBuildPath, { recursive: true, force: true }).catch(() => {}),
            fs.rm(iosPodsPath, { recursive: true, force: true }).catch(() => {}),
            fs.unlink(podfileLockPath).catch(() => {}),
        );
    }

    // Clean Android build
    if (projectStructure.androidPath) {
        const androidBuildPath = path.join(projectStructure.androidPath, 'build');
        const androidAppBuildPath = path.join(projectStructure.androidPath, 'app', 'build');
        const gradleCachePath = path.join(projectStructure.androidPath, '.gradle');
        
        cleanTasks.push(
            fs.rm(androidBuildPath, { recursive: true, force: true }).catch(() => {}),
            fs.rm(androidAppBuildPath, { recursive: true, force: true }).catch(() => {}),
            fs.rm(gradleCachePath, { recursive: true, force: true }).catch(() => {}),
        );
    }

    await Promise.all(cleanTasks);
}

/**
 * Full clean (node_modules, pods, gradle cache)
 */
export async function fullClean(projectPath: string, projectStructure: ProjectStructure): Promise<void> {
    const nodeModulesPath = path.join(projectPath, 'node_modules');
    
    await Promise.all([
        fs.rm(nodeModulesPath, { recursive: true, force: true }).catch(() => {}),
        cleanBuildDirectories(projectStructure),
    ]);
}
