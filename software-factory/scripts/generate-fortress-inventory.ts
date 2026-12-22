import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inspectUntrustedPayload } from '../lib/fortress-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function routeFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return path.replaceAll('\\', '/').endsWith('/app/.well-known/workflow') ? [] : routeFiles(path)
    return /^route\.[cm]?[jt]sx?$/.test(entry.name) && entry.isFile() ? [path] : []
  })
}

export function createInventory(packageRoot: string) {
  const routes = routeFiles(join(packageRoot, 'app'))
  let routeReviewCount = 0
  let routeInputFindings = 0
  for (const route of routes) {
    const source = readFileSync(route, 'utf8')
    if (!/\b(?:timingSafeEqual|verifySignature|requireAuth|auth\s*\()/.test(source)) routeReviewCount++
    // Scan source locally. Only counts become model inputs; source and names
    // are never included in the generated inventory.
    if (!inspectUntrustedPayload(source).allowed) routeInputFindings++
  }

  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>; devDependencies?: Record<string, string>
  }
  const lock = JSON.parse(readFileSync(join(packageRoot, 'package-lock.json'), 'utf8')) as {
    packages?: Record<string, { version?: string, integrity?: string, resolved?: string, link?: boolean }>
  }
  const direct = { ...pkg.dependencies, ...pkg.devDependencies }
  const locked = Object.entries(lock.packages ?? {}).filter(([path]) => path !== '')
  let dependencyReviewCount = 0
  let dependencyInputFindings = 0
  const registryPackages: Record<string, string[]> = Object.create(null)
  for (const [name, version] of Object.entries(direct)) {
    if (!/^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/i.test(version) || !lock.packages?.[`node_modules/${name}`]) dependencyReviewCount++
    if (!inspectUntrustedPayload({ name, version }).allowed) dependencyInputFindings++
  }
  for (const [path, entry] of locked) {
    if (entry.link || !entry.version || !entry.integrity || (entry.resolved && !entry.resolved.startsWith('https://registry.npmjs.org/'))) dependencyReviewCount++
    if (!inspectUntrustedPayload({ path, version: entry.version ?? '', resolved: entry.resolved ?? '' }).allowed) dependencyInputFindings++
    const name = path.split('node_modules/').at(-1) ?? ''
    if (!/^(@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/.test(name) || !entry.version || !/^\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?$/i.test(entry.version) || !entry.integrity || !entry.resolved?.startsWith('https://registry.npmjs.org/' + name + '/-/')) continue
    const versions = registryPackages[name] ??= []
    if (!versions.includes(entry.version)) versions.push(entry.version)
  }
  return { routeCount: routes.length, routeReviewCount, routeInputFindings, dependencyCount: locked.length, dependencyReviewCount, dependencyInputFindings, registryPackages }
}

const inventory = createInventory(root)
writeFileSync(join(root, 'lib', 'fortress-inventory.generated.json'), JSON.stringify(inventory) + '\n')
