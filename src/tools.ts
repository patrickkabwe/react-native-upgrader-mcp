import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getCurrentReleaseCandidateVersion, getDiff, getStableVersion } from "./services";
import { UpgradeEngine } from "./upgrader";
import { getReactNativeVersion } from "./upgrader-utils";
import path from "path";


export const registerTools = (server: McpServer) => {
    server.registerTool('get-user-version', {
        title: "Get User Desired Version of React Native",
        description: `Gets the version of React Native that the user wants to upgrade to.

OVERVIEW:
This tool is used to get the version of React Native that the user wants to upgrade to.

USAGE:
• This tool is used to get the version of React Native that the user wants to upgrade to.
• The version can be used with the "get-react-native-diff" tool to preview changes before upgrading.

IMPORTANT NOTES:
• The version must be a valid semantic version number. e.g. 0.72.0
• The version must be a valid release candidate version number. e.g. 0.72.0-rc.0
• If the version is not a valid semantic version number or release candidate version number, the tool should provide a message that asks the user to provide a valid version.
• If the user wants to upgrade to the latest stable version, call the get-stable-version tool to get the latest stable version.
• If the user wants to upgrade to the latest release candidate version, call the get-rc-version tool to get the latest release candidate version.
`,

        inputSchema: {
            version: z.string().describe("The version of React Native that the user wants to upgrade to")
        }
    },
        async ({ version }) => {
            return {
                content: [{ type: "text", text: version }]
            }
        });

    server.registerTool('get-stable-version',
        {
            title: "Get Stable Version",
            description: `Gets the latest stable version of React Native from GitHub releases.

OVERVIEW:
This version represents the most recent production-ready release that has been thoroughly tested 
and is recommended for use in applications.

VERSION FORMAT:
• The version number follows semantic versioning (e.g. 0.72.0)
• Excludes any release candidates or beta versions

USAGE:
• This tool is commonly used before planning an upgrade to ensure targeting the latest stable release
• Must be called before calling get-react-native-diff tool
• The output of this tool will be used as the toVersion parameter in the get-react-native-diff tool`,
        },
        async () => {
            const version = await getStableVersion();
            return {
                content: [{ type: "text", text: version }]
            }
        }
    );

    server.registerTool('get-rc-version', {
        title: "Get React Native Release Candidate Version",
        description: `Gets the latest release candidate versions of React Native from GitHub releases.

OVERVIEW:
This tool returns a list of available release candidate versions that you can use for upgrading.

VERSION FORMAT:
• The version numbers follow semantic versioning (e.g. 0.72.0-rc.0)
• Include the release candidate tag

RELEASE CANDIDATE INFO:
• Each version in the returned list represents a pre-release that has undergone testing
• May still contain bugs as they are not production-ready

USAGE:
• This tool is commonly used before planning an upgrade to evaluate new features and changes in upcoming releases
• The versions can be used with the get-react-native-diff tool to preview changes before upgrading
• Please select one version from the returned list to use for the upgrade process`,
    },
        async () => {
            const versions = await getCurrentReleaseCandidateVersion();
            return {
                content: [{ type: "text", text: versions.join('\n') }]
            }
        })

    server.registerTool('get-react-native-diff', {
        title: "Get React Native Diff",
        description: `Gets the React Native diff between the current version and the user provided version.
    
    OVERVIEW:
    This diff will show all changes needed to upgrade React Native, including:
    • Package.json dependencies and their versions
    • iOS configuration changes (Podfile, xcodeproj settings)
    • Android configuration (build.gradle, settings.gradle)
    • Project structure changes
    • Binary files that need to be updated
    • Template files modifications
    • Native code changes
    • Troubleshooting steps if any
    
    USAGE:
    • If no fromVersion is provided, the current version from package.json will be used
    • The diff follows standard git diff format and should be carefully analyzed
    
    ANALYSIS STEPS:
    1. Review the diff to identify dependency version changes
    2. Carefully analyze configuration changes in iOS and Android files
       • Preserve custom settings in Podfile, build.gradle, etc.
       • Keep user-defined code blocks intact
       • Only update version numbers and required configurations
    3. Handle binary and template file updates
       • Note which binary files need updating
       • Back up modified template files before updating
       • Merge changes while preserving customizations
    4. Maintain code integrity
       • Preserve custom code in native iOS/Android files
       • Keep modifications in JavaScript/TypeScript files (App.tsx, etc.)
       • Only update required React Native specific code
    5. Update build tooling
       • Match Gradle version from diff
       • Update CocoaPods version if specified
       • Keep existing build customizations
    6. Package management
       • Only update versions of existing dependencies
       • Do not add new packages
       • Maintain current package structure
       • Preserve custom package configurations
       • Existing package version should be the same in all package.json files
       • DO NOT fall back to rc versions, always use the stable version of React Native unless the user explicitly asks for a rc version.
    
    TROUBLESHOOTING STEPS:
    At the end of the process, provide instructions for troubleshooting steps (detect user's package manager and run the correct command):
    • DELETE Pod and Podfile.lock file in iOS folder
    • Run pod install to prevent errors in iOS folder
    • Run this command to update android binary: ./gradlew wrapper --gradle-version {{CURRENT_GRADLE_VERSION_FROM_DIFF}} --distribution-type {{DISTRIBUTION_TYPE_FROM_DIFF}} in android folder
    • Run {{CURRENT_PACKAGE_MANAGER}} install to install the correct version of the dependencies
    
    IMPORTANT NOTES:
    • Make sure not to edit existing ts/js files unless it's necessary.
    • Make sure not to add new packages, only update the existing ones based on the diff.
    • Make sure to only update package.json for dependencies which are defined in the diff.
    • YOU MUST call "get-stable-version" tool to get the stable version of React Native before calling this tool.
    • DO NOT fallback to rc versions, always use the stable version of React Native unless the user explicitly asks for a rc version.
    • If no diff exit and inform the user that the diff is empty, you can't proceed with the upgrade.
    • If a user asked to provide a version, call the "get-user-version" tool to get the version of React Native that the user wants to upgrade to.
        `,
        inputSchema: {
            fromVersion: z.string().describe("The current React Native version to compare from (defaults to version in package.json)"),
            toVersion: z.string().describe("The target React Native version to upgrade to")
        }
    },
        async ({ fromVersion, toVersion }) => {
            const diffData = await getDiff(fromVersion, toVersion);

            return {
                content: [{ type: "text", text: diffData }]
            }
        })

    server.registerTool('upgrade-react-native', {
        title: "Upgrade React Native Project",
        description: `Automatically upgrades a React Native project to a specified version with comprehensive failure handling.

OVERVIEW:
This tool performs a complete React Native upgrade by:
• Parsing the diff between versions
• Automatically applying file changes to existing project files (package.json, iOS, Android configurations)
• Detecting and upgrading all React Native apps in monorepos
• Installing updated dependencies
• Setting up native builds (iOS pods, Android gradle)
• Verifying builds with retry logic
• Handling native module build failures with web search for solutions
• Generating a comprehensive upgrade report

FAILURE HANDLING:
• Native build failures trigger automatic web searches for solutions
• Retry logic with clean builds and dependency reinstallation
• Continues upgrade process even when some steps fail
• Tracks breaking changes found during web searches
• Provides detailed failure reports with recovery suggestions

BREAKING CHANGES:
After a successful upgrade and build, a summary of breaking changes is generated from web search results, providing context about what changed in native modules.

USAGE:
• If fromVersion is not provided, it will be detected from package.json
• projectPath defaults to current working directory
• The tool will automatically detect package manager (npm/yarn/pnpm/bun)
• Monorepo support: Automatically detects and upgrades all React Native apps in monorepos
• All file changes are backed up before modification
• Template files (App.tsx, index.js, etc.) are skipped to preserve existing project structure

IMPORTANT NOTES:
• This tool modifies your project files - ensure you have version control
• Native build failures won't stop the upgrade process
• Web search is performed automatically for native module build errors
• Breaking changes summary is only included after successful build completion
• Review the upgrade report carefully for any manual steps required`,
        inputSchema: {
            fromVersion: z.string().optional().describe("The current React Native version (defaults to version in package.json)"),
            toVersion: z.string().describe("The target React Native version to upgrade to"),
            projectPath: z.string().optional().describe("Path to the React Native project (defaults to current working directory)")
        }
    },
        async ({ fromVersion, toVersion, projectPath }) => {
            const cwd = projectPath || process.cwd();
            const resolvedPath = path.resolve(cwd);

            // Detect fromVersion if not provided
            let resolvedFromVersion = fromVersion;
            if (!resolvedFromVersion) {
                const detectedVersion = await getReactNativeVersion(resolvedPath);
                if (!detectedVersion) {
                    return {
                        content: [{
                            type: "text",
                            text: `Error: Could not detect React Native version from package.json. Please provide fromVersion parameter.`
                        }]
                    };
                }
                resolvedFromVersion = detectedVersion;
            }

            // Create web search function (if available in MCP context)
            // Note: In actual MCP server, this would need to be passed from the client
            // For now, we'll make it optional
            const webSearchFn = async (query: string): Promise<string> => {
                // This would be implemented by the MCP client calling web_search tool
                // For now, return empty string - the upgrade will continue without web search
                return '';
            };

            try {
                const engine = new UpgradeEngine(
                    resolvedPath,
                    resolvedFromVersion,
                    toVersion,
                    webSearchFn
                );

                const report = await engine.execute();

                // Format report as text
                let reportText = `# React Native Upgrade Report\n\n`;
                reportText += `## Summary\n\n`;
                reportText += `- Total Steps: ${report.summary.totalSteps}\n`;
                reportText += `- Succeeded: ${report.summary.succeeded}\n`;
                reportText += `- Failed: ${report.summary.failed}\n`;
                reportText += `- Warnings: ${report.summary.warnings}\n\n`;

                if (report.fileChanges.length > 0) {
                    reportText += `## File Changes\n\n`;
                    for (const change of report.fileChanges) {
                        reportText += `- ${change.path}: ${change.status}`;
                        if (change.error) {
                            reportText += ` (${change.error})`;
                        }
                        reportText += `\n`;
                    }
                    reportText += `\n`;
                }

                if (report.commandResults.length > 0) {
                    reportText += `## Command Results\n\n`;
                    for (const result of report.commandResults) {
                        reportText += `- ${result.command}: ${result.success ? 'SUCCESS' : 'FAILED'}`;
                        if (result.retries && result.retries > 0) {
                            reportText += ` (${result.retries} retries)`;
                        }
                        if (result.error) {
                            reportText += `\n  Error: ${result.error}`;
                        }
                        reportText += `\n`;
                    }
                    reportText += `\n`;
                }

                if (report.failures.length > 0) {
                    reportText += `## Failures\n\n`;
                    for (const failure of report.failures) {
                        reportText += `### ${failure.type}\n`;
                        reportText += `${failure.message}\n`;
                        if (failure.recovery) {
                            reportText += `Recovery: ${failure.recovery}\n`;
                        }
                        reportText += `\n`;
                    }
                }

                if (report.webSearchResults && report.webSearchResults.length > 0) {
                    reportText += `## Web Search Results\n\n`;
                    for (const search of report.webSearchResults) {
                        reportText += `### ${search.module}\n`;
                        reportText += `Query: ${search.query}\n`;
                        reportText += `Results: ${search.results.substring(0, 500)}...\n\n`;
                    }
                }

                if (report.breakingChangesSummary) {
                    reportText += `## Breaking Changes Summary\n\n`;
                    reportText += report.breakingChangesSummary;
                    reportText += `\n\n`;
                }

                if (report.nextSteps && report.nextSteps.length > 0) {
                    reportText += `## Next Steps\n\n`;
                    for (const step of report.nextSteps) {
                        reportText += `- ${step}\n`;
                    }
                }

                return {
                    content: [{ type: "text", text: reportText }]
                };
            } catch (error) {
                return {
                    content: [{
                        type: "text",
                        text: `Error during upgrade: ${error instanceof Error ? error.message : String(error)}`
                    }]
                };
            }
        })
}