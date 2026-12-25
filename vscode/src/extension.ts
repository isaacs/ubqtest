// Starts `ubq lsp` (https://ubq.dev/guide/#editors) for the first
// workspace folder that has ubq: the code that no test ran, the
// failures of the last run, and on hover the tests that ran a line.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as vscode from 'vscode'
import { LanguageClient, type Location } from 'vscode-languageclient/node'

const BIN = process.platform === 'win32' ? 'ubq.cmd' : 'ubq'

/** The ubq command of the project at `root`, or of a folder above it, such as the root of a workspace. */
const command = (root: string): string | undefined => {
  for (let dir = root; ; dir = dirname(dir)) {
    const bin = join(dir, 'node_modules', '.bin', BIN)
    if (existsSync(bin)) return bin
    if (dirname(dir) === dir) return undefined
  }
}

/** Runs the tests that ran the line of the cursor: the code action of the server. True if it ran them. */
const runLine = async (): Promise<boolean> => {
  const editor = vscode.window.activeTextEditor
  if (!editor) return false
  const at = editor.selection.active
  const actions = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[] | undefined>(
    'vscode.executeCodeActionProvider',
    editor.document.uri,
    new vscode.Range(at, at),
  )
  const run = actions
    ?.map(a => a.command)
    .find((c): c is vscode.Command => typeof c === 'object' && c.command === 'ubq.run')
  if (!run) {
    void vscode.window.showInformationMessage('ubq: no test ran this line, or the file changed after its last run')
    return false
  }
  await vscode.commands.executeCommand(run.command, ...(run.arguments ?? []))
  return true
}

let client: LanguageClient | undefined

/**
 * Goes to the tests that ran the code of the cursor, from the
 * request `ubq/tests` of the server. One test: VS Code goes to it.
 * More: the peek view, as for a definition with many places.
 */
const goToTests = async (): Promise<void> => {
  const editor = vscode.window.activeTextEditor
  if (!editor || !client) return
  const at = editor.selection.active
  const places = await client.sendRequest<Location[]>(
    'ubq/tests',
    client.code2ProtocolConverter.asTextDocumentPositionParams(editor.document, at),
  )
  await vscode.commands.executeCommand(
    'editor.action.goToLocations',
    editor.document.uri,
    at,
    places.map(p => client!.protocol2CodeConverter.asLocation(p)),
    places.length === 1 ? 'goto' : 'peek',
    'ubq: no test ran this code, or the file changed after the last run of its tests',
  )
}

export const activate = async (context: vscode.ExtensionContext): Promise<void> => {
  context.subscriptions.push(
    vscode.commands.registerCommand('ubq.runLine', runLine),
    vscode.commands.registerCommand('ubq.tests', goToTests),
  )
  const folder = vscode.workspace.workspaceFolders?.find(f => f.uri.scheme === 'file' && command(f.uri.fsPath))
  if (!folder) return
  const root = folder.uri.fsPath
  client = new LanguageClient(
    'ubq',
    'ubq',
    // Windows starts a .cmd file only through a shell.
    { command: command(root)!, args: ['lsp'], options: { cwd: root, shell: process.platform === 'win32' } },
    {
      documentSelector: ['javascript', 'javascriptreact', 'typescript', 'typescriptreact'].map(language => ({
        scheme: 'file',
        language,
      })),
      workspaceFolder: folder,
    },
  )
  await client.start()
}

export const deactivate = (): Promise<void> | undefined => client?.stop()
