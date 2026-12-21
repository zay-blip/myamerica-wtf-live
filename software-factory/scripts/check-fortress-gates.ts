import ts from 'typescript'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectUntrustedPayload } from '../lib/fortress-core'

type Gate = 'model' | 'public-secret' | 'external-search'
export type Violation = { gate: Gate; file: string; line: number }

const sensitive = /(?:secret|password|token|private.?key|service.?key|service.?role|api.?key|credential|database.?url|connection.?string)/i
const publicKey = /\bNEXT_PUBLIC_[A-Z0-9_]+\b/i
const sdkNames = new Set(['generateText', 'streamText', 'WorkflowAgent', 'ToolLoopAgent', 'generateObject', 'streamObject', 'gateway', 'wrapLanguageModel', 'createGateway'])
const sdkModules = /^(?:ai|@ai-sdk\/(?:workflow|gateway|anthropic|openai|google|xai|fireworks|amazon-bedrock))$/
const searchModules = /(?:tavily|serper|exa-js|brave-search|web-search|grounding)/i
const searchNames = /^(?:lookup|webSearch|searchWeb|search|ground|grounding|searchTool|externalSearch)$/i

function propertyName(name: ts.PropertyName | ts.BindingName | undefined): string | undefined {
  if (!name) return undefined
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text
  if (ts.isComputedPropertyName(name) && ts.isStringLiteral(name.expression)) return name.expression.text
  return undefined
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isNonNullExpression(expression)) expression = expression.expression
  return expression
}

function calleeName(expression: ts.Expression): string | undefined {
  expression = unwrap(expression)
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteral(expression.argumentExpression)) return expression.argumentExpression.text
  return undefined
}

// Resolve a local constant in its enclosing lexical block. Mutable aliases,
// shadowed parameters, unknown expressions and ambiguous bindings fail closed.
function localInitializer(identifier: ts.Identifier): ts.Expression | undefined {
  for (let scope: ts.Node | undefined = identifier.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some(parameter => propertyName(parameter.name) === identifier.text)) return undefined
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue
    for (const statement of scope.statements) {
      if (!ts.isVariableStatement(statement)) continue
      const declaration = statement.declarationList.declarations.find(item => propertyName(item.name) === identifier.text)
      if (!declaration) continue
      return declaration.pos < identifier.pos && (statement.declarationList.flags & ts.NodeFlags.Const) ? declaration.initializer : undefined
    }
  }
  return undefined
}

function locallyShadowed(identifier: ts.Identifier): boolean {
  for (let scope: ts.Node | undefined = identifier.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some(parameter => propertyName(parameter.name) === identifier.text)) return true
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue
    if (scope.statements.some(statement => ts.isVariableStatement(statement) && statement.declarationList.declarations.some(item => propertyName(item.name) === identifier.text))) return true
  }
  return false
}

export function checkSource(file: string, content: string): Violation[] {
  file = file.replaceAll('\\', '/')
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?jsx?$/.test(file) ? ts.ScriptKind.JSX : ts.ScriptKind.TS)
  const findings: Violation[] = []
  const imports = new Map<string, { module: string; original: string }>()
  const functions = new Map<string, ts.FunctionDeclaration>()
  const approvedText = /(?:^|\/)software-factory\/lib\/text\.ts$/.test(file) || file === 'lib/text.ts'
  const approvedAgent = /(?:^|\/)software-factory\/lib\/agent\.ts$/.test(file) || file === 'lib/agent.ts'
  const approvedGateway = /(?:^|\/)software-factory\/lib\/gateway\.ts$/.test(file) || file === 'lib/gateway.ts'
  const approvedSearch = /(?:^|\/)software-factory\/lib\/search\.ts$/.test(file) || file === 'lib/search.ts'
  const approvedGithub = /(?:^|\/)software-factory\/lib\/github\.ts$/.test(file) || file === 'lib/github.ts'
  const approvedAudit = /(?:^|\/)software-factory\/lib\/fortress-audit\.ts$/.test(file) || file === 'lib/fortress-audit.ts'
  const approvedInstrumentation = /(?:^|\/)software-factory\/instrumentation\.ts$/.test(file) || file === 'instrumentation.ts'
  function fail(node: ts.Node, gate: Gate) {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    if (!findings.some(entry => entry.gate === gate && entry.line === line)) findings.push({ gate, file, line })
  }

  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) functions.set(statement.name.text, statement)
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    const module = statement.moduleSpecifier.text
    const clause = statement.importClause
    if (!clause || clause.isTypeOnly) continue
    if (/^@ai-sdk\//.test(module) && !['@ai-sdk/otel', '@ai-sdk/workflow'].includes(module) && !(clause.namedBindings && ts.isNamedImports(clause.namedBindings) && clause.namedBindings.elements.every(entry => entry.isTypeOnly) && !clause.name)) fail(statement, 'model')
    if (clause.name) imports.set(clause.name.text, { module, original: 'default' })
    if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
      imports.set(clause.namedBindings.name.text, { module, original: '*' })
      if (sdkModules.test(module) || searchModules.test(module)) fail(statement, sdkModules.test(module) ? 'model' : 'external-search')
    } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const entry of clause.namedBindings.elements) {
        if (entry.isTypeOnly) continue
        const original = entry.propertyName?.text ?? entry.name.text
        imports.set(entry.name.text, { module, original })
        if (sdkModules.test(module) && sdkNames.has(original)) {
          const allowed = (approvedText && module === 'ai' && ['generateText', 'streamText'].includes(original)) ||
            (approvedAgent && module === '@ai-sdk/workflow' && original === 'WorkflowAgent') ||
            (approvedGateway && module === 'ai' && ['gateway', 'wrapLanguageModel'].includes(original))
          if (!allowed) fail(entry, 'model')
        }
      }
    }
    if (searchModules.test(module) && !approvedSearch) fail(statement, 'external-search')
    if (sdkModules.test(module) && clause.name) fail(statement, 'model')
  }

  function imported(expression: ts.Expression, moduleSuffix: string, original: string): boolean {
    expression = unwrap(expression)
    if (!ts.isIdentifier(expression) || locallyShadowed(expression)) return false
    const binding = imports.get(expression.text)
    return !!binding && binding.module.endsWith(moduleSuffix) && binding.original === original
  }

  function guardedValue(expression: ts.Expression | undefined, helper: string, depth = 0): boolean {
    if (!expression || depth > 8) return false
    expression = unwrap(expression)
    if (ts.isIdentifier(expression)) return guardedValue(localInitializer(expression), helper, depth + 1)
    return ts.isCallExpression(expression) && imported(expression.expression, '/fortress-core', helper)
  }

  function protectedModel(expression: ts.Expression | undefined, depth = 0): boolean {
    if (!expression || depth > 8) return false
    expression = unwrap(expression)
    if (ts.isConditionalExpression(expression)) return protectedModel(expression.whenTrue, depth + 1) && protectedModel(expression.whenFalse, depth + 1)
    if (ts.isCallExpression(expression)) return imported(expression.expression, '/gateway', 'factoryModel') && guardedValue(expression.arguments[0], 'getFortressModelConfig')
    if (ts.isIdentifier(expression)) {
      const local = localInitializer(expression)
      if (local) return protectedModel(local, depth + 1)
      if (locallyShadowed(expression)) return false
      const body = functions.get(expression.text)?.body
      if (!body || !body.statements.some(statement => ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text === 'use step')) return false
      const returns = body.statements.filter(ts.isReturnStatement)
      return returns.length === 1 && protectedModel(returns[0]?.expression, depth + 1)
    }
    return false
  }

  function checkModelOptions(node: ts.CallExpression | ts.NewExpression) {
    const options = node.arguments?.[0] && unwrap(node.arguments[0])
    if (!options || !ts.isObjectLiteralExpression(options) || options.properties.some(ts.isSpreadAssignment)) { fail(node, 'model'); return }
    const field = (name: string) => options.properties.find(property => ts.isPropertyAssignment(property) && propertyName(property.name) === name) as ts.PropertyAssignment | undefined
    const model = field('model')?.initializer
    const telemetry = field('telemetry')?.initializer
    if (!protectedModel(model) || !telemetry || !ts.isPropertyAccessExpression(telemetry) || telemetry.name.text !== 'telemetry' || !guardedValue(telemetry.expression, 'getFortressModelConfig')) fail(node, 'model')
  }

  function sensitiveValue(expression: ts.Expression | undefined, depth = 0): boolean {
    if (!expression || depth > 8) return false
    if (sensitive.test(expression.getText(source))) return true
    if (ts.isStringLiteral(expression) && inspectUntrustedPayload(expression.text).findings.includes('credential')) return true
    if (ts.isIdentifier(expression)) return sensitiveValue(localInitializer(expression), depth + 1)
    let found = false
    ts.forEachChild(expression, child => { if (ts.isExpression(child) && sensitiveValue(child, depth + 1)) found = true })
    return found
  }

  function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) {
      const binding = imports.get(node.text)
      if (binding && sdkModules.test(binding.module) && ['generateText', 'streamText', 'WorkflowAgent'].includes(binding.original) &&
          !ts.isImportSpecifier(node.parent) && !(ts.isCallExpression(node.parent) || ts.isNewExpression(node.parent))) fail(node, 'model')
    }
    if ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && publicKey.test(node.text) && sensitive.test(node.text)) fail(node, 'public-secret')
    if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) {
      const key = propertyName(node.name)
      if (key && publicKey.test(key) && sensitiveValue(node.initializer)) fail(node, 'public-secret')
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && publicKey.test(node.left.getText(source)) && sensitiveValue(node.right)) fail(node, 'public-secret')
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && (sdkModules.test(node.moduleSpecifier.text) || searchModules.test(node.moduleSpecifier.text))) fail(node, sdkModules.test(node.moduleSpecifier.text) ? 'model' : 'external-search')
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = unwrap(node.expression)
      const name = calleeName(expression)
      const binding = ts.isIdentifier(expression) ? imports.get(expression.text) : undefined
      const original = binding?.original ?? name
      if (binding && sdkModules.test(binding.module) && ['generateText', 'streamText', 'WorkflowAgent'].includes(binding.original)) checkModelOptions(node)
      else if (original === 'WorkflowAgent' || (original === 'generateText' || original === 'streamText') && !binding) fail(node, 'model')
      if (ts.isCallExpression(node) && (name === 'require' || expression.kind === ts.SyntaxKind.ImportKeyword)) {
        const module = node.arguments[0]
        if (module && ts.isStringLiteral(module)) {
          const awaited = ts.isAwaitExpression(node.parent) ? node.parent.parent : undefined
          const telemetryImport = approvedInstrumentation && expression.kind === ts.SyntaxKind.ImportKeyword && module.text === 'ai' && awaited && ts.isVariableDeclaration(awaited) && ts.isObjectBindingPattern(awaited.name) && awaited.name.elements.length === 1 && propertyName(awaited.name.elements[0]?.name) === 'registerTelemetry' && !awaited.name.elements[0]?.propertyName && !awaited.name.elements[0]?.dotDotDotToken
          if (sdkModules.test(module.text) && !telemetryImport || /^@ai-sdk\//.test(module.text) && module.text !== '@ai-sdk/otel') fail(node, 'model')
          if (searchModules.test(module.text)) fail(node, 'external-search')
        }
      }
      if (name === 'fetch') {
        const url = node.arguments?.[0]?.getText(source) ?? ''
        const registryAudit = approvedAudit && /^['"]https:\/\/registry\.npmjs\.org\/-\/npm\/v1\/security\/advisories\/bulk['"]$/.test(url)
        if (!registryAudit && !(approvedGithub && /^['"]https:\/\/api\.github\.com\/repos\/['"]\s*\+/.test(url)) && !guardedValue(node.arguments?.[0], 'sanitizeOutboundSearchQuery')) fail(node, 'external-search')
      } else if (original && searchNames.test(original)) {
        if (!guardedValue(node.arguments?.[0], 'sanitizeOutboundSearchQuery')) fail(node, 'external-search')
      } else if (name && /^(?:execute|invoke|call|query|run)$/.test(name) && ts.isPropertyAccessExpression(expression)) {
        const receiver = calleeName(expression.expression)
        const receiverImport = receiver && imports.get(receiver)
        if (receiver && (searchNames.test(receiver) || receiverImport && searchModules.test(receiverImport.module)) && !guardedValue(node.arguments?.[0], 'sanitizeOutboundSearchQuery')) fail(node, 'external-search')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return findings
}

export function checkConfig(file: string, content: string): Violation[] {
  return content.split(/\r?\n/).flatMap((line, index) => {
    const key = line.match(/\bNEXT_PUBLIC_[A-Z0-9_]+\b/i)
    if (!key || /^\s*[#;]/.test(line)) return []
    const value = line.slice((key.index ?? 0) + key[0].length)
    return sensitive.test(key[0]) || sensitive.test(value) || inspectUntrustedPayload(value).findings.includes('credential') ? [{ gate: 'public-secret' as const, file, line: index + 1 }] : []
  })
}

const ignored = new Set(['.git', '.next', '.vercel', 'node_modules', 'assets', '__grok', 'data', 'tests', 'public', 'coverage', 'dist', 'build', 'traces'])
function scan(directory: string, root: string, tracked: Set<string>): Violation[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (ignored.has(entry.name)) return []
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (relative(root, path).replaceAll('\\', '/') === 'software-factory/app/.well-known/workflow') return []
      return scan(path, root, tracked)
    }
    if (!entry.isFile()) return []
    const file = relative(root, path).replaceAll('\\', '/')
    if (entry.name === 'check-fortress-gates.ts' || entry.name.endsWith('.generated.json') || entry.name.endsWith('.d.ts')) return []
    if (/\.[cm]?[jt]sx?$/.test(entry.name)) return checkSource(file, readFileSync(path, 'utf8'))
    if (entry.name === '.env.example' || /^\.env(?:\.|$)/.test(entry.name) && tracked.has(file) || /\.(?:ya?ml|json)$/.test(entry.name) && !/lock\.json$|lock\.yaml$/.test(entry.name)) return checkConfig(file, readFileSync(path, 'utf8'))
    return []
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0'))
  const violations = scan(root, root, tracked)
  if (violations.length) {
    for (const { file, line, gate } of violations) console.error(`${file}:${line} Fortress ${gate} gate failed`)
    process.exitCode = 1
  } else console.log('Fortress gates passed: model configuration, public secrets, outbound search')
}
