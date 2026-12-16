<img width="1532" height="324" alt="react-native-upgrader-mcp-cover" src="https://github.com/user-attachments/assets/dc1b4694-6943-436a-b288-ed54da5d5dec" />

# react-native-upgrader-mcp
A Model Context Protocol (MCP) server that streamlines React Native project upgrades. It provides developers with automated tools to seamlessly upgrade React Native CLI projects to any desired version or the latest stable release. The MCP Server uses `rn-diff-purge` to generate the diff.

## 🚀 Features

-   **Version Management**: Fetch and track the latest stable React Native versions with semantic versioning support
-   **Upgrade Automation**: Generate detailed upgrade/downgrade diffs between versions with step-by-step migration guidance
-   **Automatic Upgrades**: Fully automated React Native project upgrades with intelligent file merging and failure recovery
-   **Failure Resilience**: Continues upgrade process even when native module builds fail, with automatic web search for solutions
-   **Breaking Changes Summary**: Provides comprehensive breaking changes summary after successful upgrades
-   **Release Candidate Support**: Access and evaluate pre-release versions for early testing and feature validation

> **Important:** This MCP Server is not compatible with Expo projects.

## 🔧 Setup

### Cursor

1. Open Cursor Settings
2. Look for an option called "Tools and integrations" and click on it
3. Click on "New MCP Server"
4. Configure:
    ```json
    {
        "mcpServers": {
            "react-native-upgrader-mcp": {
                "command": "npx",
                "args": ["-y", "react-native-upgrader-mcp"]
            }
        }
    }
    ```
5. Restart Cursor

### VS Code

1. Install MCP extension (e.g., "MCP Server Manager")
2. Configure:
    ```json
    {
        "mcp.servers": {
            "react-native-upgrader-mcp": {
                "command": "npx",
                "args": ["-y", "react-native-upgrader-mcp"]
            }
        }
    }
    ```

## 🛠️ Tools

-   `get-stable-version` - Get latest stable version
-   `get-react-native-diff` - Generate upgrade diff between versions
-   `get-rc-version` - Get RC versions
-   `upgrade-react-native` - **Automatically upgrade React Native projects with comprehensive failure handling**

### `upgrade-react-native` Tool

The `upgrade-react-native` tool performs fully automated React Native upgrades with intelligent failure handling:

#### Key Capabilities

- **Automatic File Updates**: Parses diffs and applies changes to existing project files (package.json, iOS, and Android configurations)
- **Monorepo Support**: Automatically detects and upgrades all React Native apps in monorepos
- **Smart File Merging**: Preserves custom code while applying React Native-specific updates
- **Template File Handling**: Skips template files (App.tsx, index.js, etc.) to preserve existing project structure
- **Dependency Management**: Automatically installs updated dependencies using your package manager (npm/yarn/pnpm/bun)
- **Native Build Setup**: Configures iOS pods and Android gradle automatically
- **Failure Recovery**: 
  - Automatically searches the web for solutions when native module builds fail
  - Retries with clean builds and dependency reinstallation
  - Continues upgrade process even when some steps fail
- **Breaking Changes Summary**: After successful upgrade, provides a comprehensive summary of breaking changes found during web searches

#### Failure Handling Strategy

1. **Native Build Failures**:
   - Parses error output to identify problematic native modules
   - Performs targeted web searches for solutions
   - Attempts automated fixes (version updates, configuration changes)
   - Retries with clean builds and full dependency reinstallation
   - Continues upgrade even if fixes don't resolve the issue

2. **File Update Failures**:
   - Logs failures and attempts manual merge when possible
   - Skips files with merge conflicts
   - Continues with remaining files

3. **Dependency Installation Failures**:
   - Retries with different strategies
   - Continues upgrade even if installation fails
   - Reports missing dependencies in final report

#### Usage

```typescript
// Upgrade to latest stable version
upgrade-react-native({
  toVersion: "0.73.0",
  // fromVersion is optional - will be detected from package.json
  // projectPath is optional - defaults to current working directory
})
```

#### Upgrade Report

The tool returns a comprehensive report including:
- Summary of succeeded/failed/warning steps
- List of all file changes with status
- Command execution results
- Detailed failure information with recovery suggestions
- Web search results for native module failures
- Breaking changes summary (after successful build)
- Next steps for manual actions if needed

#### Important Notes

- All file modifications are backed up before changes
- The tool preserves your custom code and configurations
- **Monorepo Support**: If your project is a monorepo, all React Native apps will be upgraded automatically
- Template files (App.tsx, index.js, etc.) are not created/modified to preserve your existing project structure
- Native build failures won't stop the upgrade process
- Web search is performed automatically for native module errors
- Breaking changes summary is only included after successful build completion

## 🛠️ Development

```bash
git clone https://github.com/patrickkabwe/react-native-upgrader-mcp.git
cd react-native-upgrader-mcp
bun install
bun run build
bun run dev
```

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Submit a pull request

## 📄 License

[MIT License](./LICENSE)
