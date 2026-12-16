/**
 * 商业化闭源 / 客户端 App 本地四维质检引擎（功能 / 性能 / UI / GEO）。
 *
 * 为什么独立成第六套引擎：
 *   前五套（GitHub / npm / 网页 / 个人首页 / 品牌 GEO）面向公开资产；
 *   商业化闭源桌面/Web App 不公开仓库，源码不出本机，且评判重点不是 star/LICENSE，
 *   而是「功能靠不靠谱、性能轻不轻快、UI 有没有视觉门禁和双主题、GEO 商业化曝光能不能被搜到」。
 *
 * 四维（每维满分 10，读不到的项通过 normalizeDim 从分母剔除，绝不猜分）：
 *   ① 功能 (func) — 自动化测试、CI 流水线、静态/类型护栏、E2E 真实交互、产品出厂四件套（日志/反馈/埋点/热更新）
 *   ② 性能 (perf) — 实测构建包体 gzip 预算、大图资源护栏、锁文件与依赖体量、构建/懒加载信号、可选线上 TTFB
 *   ③ UI   (ui)   — 真实浏览器视觉门禁（app-ci / agent-eyes / Playwright）、设计 Token 体系、深浅双主题、无障碍与响应、Toast/错误/空态反馈
 *   ④ GEO  (geo)  — 商业化官网/落地页入口、AI 可读性（llms.txt / AGENTS.md）、SEO/OG/JSON-LD、robots/sitemap 放行 AI 爬虫、商业下载/转化入口
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join, relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { SCORE_HINT, SCORE_LABELS } from './score-labels.js'

const AI_CRAWLERS = ['gptbot', 'claudebot', 'claude-web', 'perplexitybot', 'google-extended', 'ccbot']

/** RFC 9309 简版判定：检测 robots.txt 是否针对主流 AI 爬虫设置了根路径 Disallow: / */
function robotsBlocksAiBots(text) {
  const blocked = new Set()
  let agents = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) { agents = []; continue }
    const idx = line.indexOf(':')
    if (idx === -1) continue
    const k = line.slice(0, idx).trim().toLowerCase()
    const v = line.slice(idx + 1).trim()
    if (k === 'user-agent') {
      agents.push(v.toLowerCase())
    } else if (k === 'disallow' && v === '/') {
      for (const a of agents) {
        if (AI_CRAWLERS.includes(a)) blocked.add(a)
      }
    }
  }
  return [...blocked]
}

const clamp = (n) => Math.max(0, Math.min(10, Math.round(n * 10) / 10))

function normalizeDim(score, unv) {
  const denom = 10 - unv
  if (denom < 2) return null
  return clamp((score / denom) * 10)
}

export function bandOf(score) {
  if (score == null) return { label: '无法核实', hint: SCORE_HINT }
  if (score >= 9) return { label: SCORE_LABELS[0], hint: SCORE_HINT }
  if (score >= 6) return { label: SCORE_LABELS[1], hint: SCORE_HINT }
  if (score >= 3) return { label: SCORE_LABELS[2], hint: SCORE_HINT }
  return { label: SCORE_LABELS[3], hint: SCORE_HINT }
}

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'target', '.venv', 'venv', '__pycache__',
  '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.parcel-cache',
  '.claude', '.worktrees', '.wrangler', '.vite', '.output',
  'coverage', '.pytest_cache', '.mypy_cache', 'Pods', '.build',
  'bundle', 'dmg', 'AppDir', 'DerivedData',
])

const CODE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte',
  '.css', '.scss', '.html', '.rs', '.go', '.py', '.swift', '.yml', '.yaml', '.json', '.toml', '.md', '.txt',
])

function walkRepo(root, { maxDepth = 5, maxFiles = 2500 } = {}) {
  const files = []
  function visit(dir, depth) {
    if (depth > maxDepth || files.length >= maxFiles) return
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (files.length >= maxFiles) break
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.endsWith('.app') || entry.name.endsWith('.xcworkspace')) continue
        visit(join(dir, entry.name), depth + 1)
      } else if (entry.isFile()) {
        const full = join(dir, entry.name)
        let size = 0
        try { size = statSync(full).size } catch {}
        files.push({
          full,
          rel: relative(root, full).replace(/\\/g, '/'),
          name: entry.name,
          ext: extname(entry.name).toLowerCase(),
          size,
        })
      }
    }
  }
  visit(root, 0)
  return files
}

function safeRead(filePath, maxBytes = 200_000) {
  try {
    const st = statSync(filePath)
    if (st.size > maxBytes) return readFileSync(filePath, 'utf8').slice(0, maxBytes)
    return readFileSync(filePath, 'utf8')
  } catch { return '' }
}

function safeJson(filePath) {
  try { return JSON.parse(readFileSync(filePath, 'utf8')) } catch { return null }
}

function detectStack(root, files) {
  const rels = new Set(files.map((f) => f.rel))
  const tags = []
  if (files.some((f) => f.name === 'tauri.conf.json')) tags.push('Tauri')
  if (files.some((f) => f.name === 'wails.json')) tags.push('Wails')
  if (files.some((f) => f.name === 'Package.swift' || f.ext === '.xcodeproj' || f.ext === '.swift')) tags.push('Swift')
  if (files.some((f) => f.name === 'Cargo.toml')) tags.push('Rust')
  if (files.some((f) => f.name === 'go.mod')) tags.push('Go')
  if (files.some((f) => f.name === 'pyproject.toml')) tags.push('Python')
  if (rels.has('package.json') || files.some((f) => f.name === 'package.json')) tags.push('Node/Web')
  return tags.length ? tags : ['Unknown']
}

function collectPackageJsons(files) {
  return files
    .filter((f) => f.name === 'package.json' && f.rel.split('/').length <= 3)
    .map((f) => ({ rel: f.rel, data: safeJson(f.full) }))
    .filter((x) => x.data)
}

function cleanUrl(raw) {
  return String(raw || '').trim().replace(/[`'",.;)\]]+$/, '')
}

function isProductHomepageUrl(url) {
  if (!/^https?:\/\//i.test(url)) return false
  if (/^https?:\/\/(www\.)?(github\.com|gitlab\.com|img\.shields\.io|cdn\.jsdelivr\.net|www\.npmjs\.com)\b/i.test(url)) return false
  if (/\/updates\/latest\.json$/i.test(url) || /\.json$/i.test(url)) return false
  return true
}

function extractHomepage(pkgs, files, siteHtmls = []) {
  // 1. 优先根 package.json，再看子包，跳过 github.com/gitlab.com 仓库链接
  const sortedPkgs = [...pkgs].sort((a, b) => a.rel.split('/').length - b.rel.split('/').length)
  for (const { data } of sortedPkgs) {
    if (typeof data.homepage === 'string') {
      const u = cleanUrl(data.homepage)
      if (isProductHomepageUrl(u)) return u
    }
  }
  // 2. 落地页 canonical / og:url
  for (const f of siteHtmls) {
    const html = safeRead(f.full, 40_000)
    const m = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["'](https?:\/\/[^"']+)["']/i)
      || html.match(/<meta[^>]+property=["']og:url["'][^>]+content=["'](https?:\/\/[^"']+)["']/i)
    if (m) {
      const u = cleanUrl(m[1])
      if (isProductHomepageUrl(u)) return u
    }
  }
  // 3. wrangler.jsonc / wrangler.toml 自定义域名
  const wrangler = files.find((f) => f.name === 'wrangler.jsonc' || f.name === 'wrangler.toml')
  if (wrangler) {
    const txt = safeRead(wrangler.full)
    const m = txt.match(/pattern["']?\s*[:=]\s*["']([a-z0-9.-]+\.[a-z]{2,})["']/i)
    if (m) return `https://${m[1]}`
  }
  // 4. README 中的产品独立域名（排除 git 托管与 latest.json）
  const readme = files.find((f) => /^readme\.md$/i.test(f.rel))
  if (readme) {
    const txt = safeRead(readme.full)
    const matches = txt.matchAll(/https:\/\/[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s)"'>`]*)?/gi)
    for (const m of matches) {
      const u = cleanUrl(m[0])
      if (isProductHomepageUrl(u)) return u
    }
  }
  return null
}

function measureBuiltBundles(root) {
  // 优先匹配独立的纯前端产物目录，避免把 monorepo 根目录 dist/ 下的 server/cli 与前端混加
  const distCandidates = [
    'dist/web', 'web/dist', 'frontend/dist', 'desktop/dist', 'dist/desktop-ui',
    'desktop/ui', 'site/dist', 'portal/dist', 'website/dist', 'ui/dist',
    'dist', 'build', 'out',
  ]
  const assets = []
  for (const relDir of distCandidates) {
    const fullDir = join(root, relDir)
    if (!existsSync(fullDir)) continue
    let st
    try { st = statSync(fullDir) } catch { continue }
    if (!st.isDirectory()) continue
    const inner = walkRepo(fullDir, { maxDepth: 4, maxFiles: 400 })
    for (const f of inner) {
      if (f.ext === '.js' || f.ext === '.mjs' || f.ext === '.css') {
        if (f.rel.includes('wailsjs') || f.name.endsWith('.map')) continue
        if (relDir === 'dist' && /^(server|cli|api|worker|workers)\//i.test(f.rel)) continue
        let gz = 0
        try { gz = gzipSync(readFileSync(f.full)).length } catch {}
        assets.push({ rel: `${relDir}/${f.rel}`, raw: f.size, gz, ext: f.ext })
      }
    }
    if (assets.length > 0) break // 命中首个主构建产物目录即可，避免重复累加多份输出
  }
  if (!assets.length) return null
  const totalRaw = assets.reduce((s, a) => s + a.raw, 0)
  const totalGz = assets.reduce((s, a) => s + a.gz, 0)
  const largest = [...assets].sort((a, b) => b.gz - a.gz).slice(0, 3)
  return { count: assets.length, totalRaw, totalGz, largest }
}

const PRIORITY_SOURCE_DIR_RE = /^(src|Sources|frontend|web|ui|desktop|app|server|backend|rust|cli)\//i
const NON_SOURCE_DIR_RE = /(^|\/)(content|docs|archive|examples|data|platform-notes|sop|accounts|design)\//i

function scanCorpus(files, matcher, limit = 450) {
  // 优先扫核心源码目录，再扫其余代码文件，最后扫 docs/content，避免大仓杂项吃掉扫描上限
  const ordered = [
    ...files.filter((f) => PRIORITY_SOURCE_DIR_RE.test(f.rel) && !NON_SOURCE_DIR_RE.test(f.rel)),
    ...files.filter((f) => !PRIORITY_SOURCE_DIR_RE.test(f.rel) && !NON_SOURCE_DIR_RE.test(f.rel)),
    ...files.filter((f) => NON_SOURCE_DIR_RE.test(f.rel)),
  ]
  let scanned = 0
  const hits = []
  for (const f of ordered) {
    if (scanned >= limit) break
    if (!CODE_EXTS.has(f.ext) || f.size > 220_000) continue
    if (f.rel.includes('wailsjs/') || f.name.endsWith('.min.js') || f.name.endsWith('.lock')) continue
    scanned += 1
    const content = safeRead(f.full, 120_000)
    if (matcher.test(content)) hits.push(f.rel)
  }
  return hits
}

async function probeUrl(url, timeout = 8000) {
  const t0 = Date.now()
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'follow' })
    const text = await res.text()
    return { ok: res.ok, status: res.status, ttfb: Date.now() - t0, text, finalUrl: res.url || url }
  } catch (e) {
    return { ok: false, status: 0, ttfb: Date.now() - t0, text: '', error: e.message || 'fetch failed' }
  }
}

/**
 * 审计单个本地商业化/闭源 App 仓库（纯本地只读，零源码上传）。
 */
export async function auditLocalApp(dirPath, { url = null, live = false } = {}) {
  const root = resolve(dirPath)
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`目录不存在或不可读：${root}`)
  }

  const projectName = basename(root)
  const files = walkRepo(root)
  const stack = detectStack(root, files)
  const pkgs = collectPackageJsons(files)
  const siteHtmls = files.filter((f) =>
    f.ext === '.html' && /^(site|site\/public|website|portal|docs\/site|docs|public|web|landing)?\/?(en\/)?index\.html$/i.test(f.rel)
  )
  const detectedUrl = url || extractHomepage(pkgs, files, siteHtmls)

  const ciFiles = files.filter((f) =>
    /^\.github\/workflows\/.+\.ya?ml$/i.test(f.rel) || /^\.gitlab-ci\.ya?ml$/i.test(f.rel)
  )
  const ciText = ciFiles.map((f) => safeRead(f.full)).join('\n')

  const testFiles = files.filter((f) =>
    /(^|\/)(test|tests|__tests__|spec|e2e)\//i.test(f.rel)
    || /\.(test|spec)\.(js|mjs|ts|tsx|jsx)$/i.test(f.name)
    || /_test\.go$/i.test(f.name)
    || /^test_.*\.py$/i.test(f.name)
    || /Tests\.swift$/i.test(f.name)
  )
  const rustInlineTests = files.some((f) => f.ext === '.rs' && /#\[test\]/.test(safeRead(f.full)))

  const e2eFiles = files.filter((f) =>
    /(playwright|cypress|e2e|visual[_-]gate|test_.*ui.*\.py|test_event_stream\.py)/i.test(f.rel)
  )
  const hasVisualGate = /ui-visual-gate|agent-eyes\s+visual-gate|test_ui_visual_gate/i.test(ciText)
    || e2eFiles.some((f) => /visual[_-]gate/i.test(f.rel))

  // ── ① 功能 (func) ────────────────────────────────────────────────────────
  const funcDim = (() => {
    let score = 0
    const unv = 0
    const evidence = []
    const gaps = []
    const manual = ['核心业务主流程交互顺滑度与边界报错文案需人工或 Playwright 真机走查']

    const hasTests = testFiles.length > 0 || rustInlineTests
    if (hasTests) {
      score += 2
      evidence.push(`自动化测试：发现 ${testFiles.length} 个测试文件${rustInlineTests ? ' + Rust 内联 #[test]' : ''}`)
    } else {
      gaps.push('缺少自动化测试文件（单元/集成测试）')
    }

    if (ciFiles.length > 0) {
      score += 2
      evidence.push(`CI 流水线：${ciFiles.map((f) => f.rel).slice(0, 4).join(', ')}`)
    } else {
      gaps.push('未配置 GitHub Actions 或 GitLab CI 质量流水线')
    }

    const hasStaticGuard = files.some((f) =>
      ['tsconfig.json', 'check-modules.mjs', 'Cargo.toml', 'go.mod', 'Package.swift', 'mypy.ini', 'ruff.toml', 'pyrightconfig.json'].includes(f.name)
    ) || /typecheck|clippy|go vet|ruff|mypy|tsc --noEmit|swift build/i.test(ciText)
    if (hasStaticGuard) {
      score += 1.5
      evidence.push('静态/类型护栏已就位（TypeScript / Cargo clippy / Go / Swift / 模块语法检查）')
    } else {
      gaps.push('缺少类型检查或 lint 静态护栏')
    }

    if (e2eFiles.length > 0 || hasVisualGate) {
      score += 1.5
      evidence.push(`真实交互 / E2E 门禁：${e2eFiles.slice(0, 3).map((f) => f.rel).join(', ') || 'CI visual-gate'}`)
    } else {
      gaps.push('缺少真实浏览器 E2E 或端到端交互回归测试')
    }

    // 商业化产品出厂四件套：CHANGELOG + 反馈 + 埋点 + 热更新/发布流
    const hasChangelog = files.some((f) => /^changelog\.md$/i.test(f.name))
    const feedbackFileHits = files.filter((f) =>
      !NON_SOURCE_DIR_RE.test(f.rel) && /feedback/i.test(f.name) && /\.(ts|tsx|js|jsx|vue|svelte|rs|go|py|swift)$/i.test(f.ext)
    ).map((f) => f.rel)
    const feedbackHits = feedbackFileHits.length > 0
      ? feedbackFileHits
      : scanCorpus(files, /feedback\/submit|product-feedback|feedbackDialog|submitFeedback|feedback\.rs|CompanyFeedback|FeedbackForm/i)
    const analyticsFileHits = files.filter((f) =>
      !NON_SOURCE_DIR_RE.test(f.rel) && /(telemetry|analytics)/i.test(f.name) && /\.(ts|tsx|js|jsx|vue|svelte|rs|go|py|swift)$/i.test(f.ext)
    ).map((f) => f.rel)
    const analyticsHits = analyticsFileHits.length > 0
      ? analyticsFileHits
      : scanCorpus(files, /analytics\/events|app_open|app\.open|telemetry/i)
    const updaterFileHits = files.filter((f) =>
      !NON_SOURCE_DIR_RE.test(f.rel) && /(updater|auto[-_]?update|update[-_]?view)/i.test(f.name) && /\.(ts|tsx|js|jsx|vue|svelte|rs|go|py|swift|sh)$/i.test(f.ext)
    ).map((f) => f.rel)
    const updaterHits = updaterFileHits.length > 0
      ? updaterFileHits
      : scanCorpus(files, /tauri-plugin-updater|InstallUpdate|Updater\.swift|autoUpdater|latest\.json|release-all\.sh/i)

    const fourPieces = [
      ['CHANGELOG', hasChangelog],
      ['产品反馈入口', feedbackHits.length > 0],
      ['匿名埋点', analyticsHits.length > 0],
      ['自动热更新/发布', updaterHits.length > 0],
    ]
    const readyPieces = fourPieces.filter(([, ok]) => ok).map(([n]) => n)
    const missingPieces = fourPieces.filter(([, ok]) => !ok).map(([n]) => n)
    score += readyPieces.length * 0.75
    if (readyPieces.length) evidence.push(`商业化出厂四件套（${readyPieces.length}/4）：${readyPieces.join(' / ')}`)
    if (missingPieces.length) gaps.push(`出厂四件套待补：${missingPieces.join('、')}`)

    return {
      key: 'func', name: '功能',
      score: normalizeDim(score, unv),
      unverifiable: unv,
      evidence, gaps, manual,
    }
  })()

  // ── ② 性能 (perf) ────────────────────────────────────────────────────────
  const perfDim = await (async () => {
    let score = 0
    let unv = 0
    const evidence = []
    const gaps = []
    const manual = ['真实冷启动耗时、内存占用与 LCP/INP 需在目标机器/Chrome DevTools 实测']

    const bundle = measureBuiltBundles(root)
    if (!bundle) {
      unv += 3
      manual.push('未发现本地已构建前端产物（dist/），执行 build 后再核验真实 gzip 包体')
    } else {
      const gzKb = Math.round(bundle.totalGz / 1024)
      const rawKb = Math.round(bundle.totalRaw / 1024)
      const topStr = bundle.largest.map((a) => `${a.rel} (${Math.round(a.gz / 1024)} KB gz)`).join(', ')
      if (gzKb <= 300) {
        score += 3
        evidence.push(`前端产物包体轻量：${bundle.count} 个 JS/CSS 共 ${gzKb} KB gzip（原始 ${rawKb} KB）`)
      } else if (gzKb <= 600) {
        score += 2
        evidence.push(`前端产物包体中等：${gzKb} KB gzip（原始 ${rawKb} KB）；最大文件：${topStr}`)
        gaps.push(`JS/CSS gzip 合计 ${gzKb} KB（建议控制 ≤ 300 KB，重点排查：${topStr}）`)
      } else if (gzKb <= 1200) {
        score += 1
        evidence.push(`前端产物偏重：${gzKb} KB gzip；最大文件：${topStr}`)
        gaps.push(`JS/CSS gzip 合计 ${gzKb} KB，建议代码分割或裁剪重依赖（${topStr}）`)
      } else {
        evidence.push(`前端产物过大：${gzKb} KB gzip；最大文件：${topStr}`)
        gaps.push(`JS/CSS gzip 高达 ${gzKb} KB（> 1.2 MB），严重影响首屏加载（${topStr}）`)
      }
    }

    // 运行时/官网分发目录中的未压缩大图检查（> 500 KB 的 PNG/JPG/BMP/GIF）
    // 排除文档截图（docs/assets|images|brand|media）、用户内容（content/）、隐藏快照（.ui-snapshots/）与图标源
    const SHIPPED_ASSET_RE = /^(public|static|web|site|website|docs\/site|portal|frontend|desktop\/ui|ui|src|dist)\//i
    const giantImages = files.filter((f) =>
      ['.png', '.jpg', '.jpeg', '.bmp', '.gif'].includes(f.ext)
      && f.size > 500 * 1024
      && SHIPPED_ASSET_RE.test(f.rel)
      && !/(^|\/)\./.test(f.rel)
      && !/(^|\/)(icons|src-tauri\/icons|assets\/icon|docs\/(media|assets|images|brand))\//i.test(f.rel)
    )
    if (giantImages.length === 0) {
      score += 2
      evidence.push('运行时与官网分发目录无 >500 KB 未压缩大图')
    } else {
      const top = giantImages.sort((a, b) => b.size - a.size).slice(0, 3)
        .map((f) => `${f.rel} (${Math.round(f.size / 1024)} KB)`).join(', ')
      gaps.push(`分发目录发现 ${giantImages.length} 张 >500 KB 大图建议转 WebP/压缩：${top}`)
    }

    // 锁文件 + 直接生产依赖数
    const hasLock = files.some((f) =>
      ['package-lock.json', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'Cargo.lock', 'go.sum', 'uv.lock', 'Package.resolved'].includes(f.name)
    )
    const swiftPkg = files.find((f) => f.name === 'Package.swift')
    const zeroDepSwift = Boolean(swiftPkg) && stack.every((s) => s === 'Swift') && !/\.package\s*\(/i.test(safeRead(swiftPkg.full, 20_000))
    if (hasLock || zeroDepSwift) {
      score += 1
      evidence.push(hasLock ? '依赖锁文件完备（构建可复现）' : '纯 SwiftPM 零外部依赖（无需 Package.resolved）')
    } else {
      gaps.push('缺少依赖锁文件（lockfile）')
    }

    const prodDepCount = pkgs.reduce((n, p) => n + Object.keys(p.data.dependencies || {}).length, 0)
    if (prodDepCount <= 40) {
      score += 1
      evidence.push(`生产依赖体量克制（Node 直接依赖 ${prodDepCount} 个；技术栈 ${stack.join('/')}）`)
    } else {
      gaps.push(`Node 生产依赖偏多（${prodDepCount} 个），建议排查冗余包`)
    }

    // 现代打包 / 原生编译 / 懒加载信号
    const hasPerfSignal = stack.some((s) => ['Rust', 'Go', 'Swift'].includes(s))
      || files.some((f) => /vite\.config|esbuild|tsup\.config/i.test(f.name))
      || scanCorpus(files, /import\(|loading=["']lazy["']|\.woff2/i, 80).length > 0
    if (hasPerfSignal) {
      score += 1.5
      evidence.push(`具备现代构建/原生性能底座（${stack.join(' + ')}）`)
    } else {
      gaps.push('未检测到 Vite/esbuild 打包、懒加载或原生编译优化信号')
    }

    // 可选线上 TTFB 实测
    if (live && detectedUrl) {
      const probe = await probeUrl(detectedUrl)
      if (probe.ok) {
        if (probe.ttfb <= 600) {
          score += 1.5
          evidence.push(`线上站点 ${detectedUrl} 实测响应 ${probe.ttfb}ms（HTTP ${probe.status}）`)
        } else if (probe.ttfb <= 1500) {
          score += 0.75
          evidence.push(`线上站点 ${detectedUrl} 实测响应 ${probe.ttfb}ms`)
          gaps.push(`线上站点 TTFB ${probe.ttfb}ms 偏慢（建议 ≤ 600ms）`)
        } else {
          gaps.push(`线上站点 ${detectedUrl} TTFB ${probe.ttfb}ms 过慢`)
        }
      } else {
        unv += 1.5
        manual.push(`线上站点 ${detectedUrl} 探测失败（${probe.error || `HTTP ${probe.status}`}）`)
      }
    } else {
      unv += 1.5
    }

    return {
      key: 'perf', name: '性能',
      score: normalizeDim(score, unv),
      unverifiable: unv,
      evidence, gaps, manual,
    }
  })()

  // ── ③ UI (ui) ────────────────────────────────────────────────────────────
  const uiDim = (() => {
    let score = 0
    let unv = 0
    const evidence = []
    const gaps = []
    const manual = ['真实界面视觉审美、文字截断与暗黑模式对比度须以 agent-eyes visual-gate / vlm ui-review 截图实测为准']

    const isPureNativeSwift = stack.includes('Swift') && !stack.includes('Node/Web')
    const uiFiles = files.filter((f) => ['.css', '.scss', '.html', '.vue', '.tsx', '.jsx', '.svelte'].includes(f.ext))

    if (isPureNativeSwift && uiFiles.length === 0) {
      unv += 10
      manual.push('纯原生 Swift/SwiftUI App，暂不支持 Web CSS/DOM 自动化视觉门禁，需 Xcode Preview / 真机验收')
    } else {
      if (hasVisualGate) {
        score += 3
        evidence.push('已接入真实浏览器 UI 视觉门禁（ui-visual-gate / agent-eyes / Playwright）')
      } else {
        gaps.push('未接入真实浏览器 UI 视觉门禁（建议接入 webkubor/app-ci@v1.3.0 的 ui-visual-gate.yml）')
      }

      const cssText = files
        .filter((f) => f.ext === '.css' || f.ext === '.scss')
        .map((f) => safeRead(f.full, 80_000))
        .join('\n')
      const hasTokens = /--[a-z0-9-]+\s*:/i.test(cssText) || files.some((f) => /tailwind\.config/i.test(f.name))
      if (hasTokens) {
        score += 2
        evidence.push('具备设计 Token / CSS 变量体系')
      } else {
        gaps.push('未检测到 CSS 变量（--token）或 Tailwind 设计 Token 体系')
      }

      const uiCorpus = uiFiles.slice(0, 120).map((f) => safeRead(f.full, 60_000)).join('\n')
      const hasDualTheme = /prefers-color-scheme|data-theme|color-scheme|\.dark\b|dark:/i.test(cssText + '\n' + uiCorpus)
      if (hasDualTheme) {
        score += 2
        evidence.push('支持深浅双主题或系统色彩方案适配')
      } else {
        gaps.push('未检测到深浅双主题（prefers-color-scheme / data-theme）适配')
      }

      const hasA11yResp = /aria-label|role=|<meta[^>]+viewport|prefers-reduced-motion|@media/i.test(uiCorpus + '\n' + cssText)
      if (hasA11yResp) {
        score += 1.5
        evidence.push('具备响应式布局与基础无障碍（aria-label / role / viewport）')
      } else {
        gaps.push('缺少基础无障碍属性（aria-label / role）或响应式断点')
      }

      const feedbackUi = scanCorpus(files, /toast|notifyToast|role=["'](alert|status)["']|empty[-_]?state|empty-copy|showToast/i, 350)
      if (feedbackUi.length > 0) {
        score += 1.5
        evidence.push(`交互反馈态就位（Toast / Alert / 空态：${feedbackUi.slice(0, 3).join(', ')}）`)
      } else {
        gaps.push('未检测到 Toast / role="alert" / 空态等明确的用户操作反馈机制')
      }
    }

    return {
      key: 'ui', name: 'UI',
      score: normalizeDim(score, unv),
      unverifiable: unv,
      evidence, gaps, manual,
    }
  })()

  // ── ④ GEO (geo) ──────────────────────────────────────────────────────────
  const geoDim = (() => {
    let score = 0
    const unv = 0
    const evidence = []
    const gaps = []
    const manual = ['AI 搜索引擎实际提及率与引用率需用 scorecard geo / scorecard geo-track 跑固定品类题实测']

    const hasLanding = siteHtmls.length > 0 || Boolean(detectedUrl)
    if (hasLanding) {
      score += 2
      evidence.push(`商业化官网/入口：${detectedUrl || siteHtmls.map((f) => f.rel).join(', ')}`)
    } else {
      gaps.push('缺少对外官网/落地页入口（商业化产品需要独立落地页承接搜索与下载转化）')
    }

    const llmsFiles = files.filter((f) => /^(.+\/)?llms(-full)?\.txt$/i.test(f.rel))
    const agentDocs = files.filter((f) => /^(AGENTS|AGENT|SKILL)\.md$/i.test(f.name))
    if (llmsFiles.length > 0) {
      score += 1.5
      evidence.push(`AI 可读清单：${llmsFiles.map((f) => f.rel).join(', ')}`)
    } else {
      gaps.push('缺少 llms.txt（AI 搜索引擎与 Coding Agent 抓取产品定位与功能的标准入口）')
    }
    if (agentDocs.length > 0) {
      score += 1
      evidence.push(`Agent 指南：${agentDocs.slice(0, 3).map((f) => f.rel).join(', ')}`)
    } else {
      gaps.push('缺少 AGENTS.md 或 SKILL.md')
    }

    // SEO / OG / JSON-LD 元数据检查
    const htmlCorpus = siteHtmls.map((f) => safeRead(f.full, 80_000)).join('\n')
    const hasTitleDesc = /<title>[^<]+<\/title>/i.test(htmlCorpus) && /<meta[^>]+name=["']description["']/i.test(htmlCorpus)
    const hasOg = /property=["']og:(title|description|image)["']/i.test(htmlCorpus)
    const hasJsonLd = /application\/ld\+json/i.test(htmlCorpus)
    if (hasTitleDesc) score += 1
    if (hasOg) score += 0.75
    if (hasJsonLd) score += 0.75
    if (hasTitleDesc || hasOg || hasJsonLd) {
      const items = [hasTitleDesc && 'title+description', hasOg && 'OpenGraph', hasJsonLd && 'JSON-LD'].filter(Boolean)
      evidence.push(`页面元数据：${items.join(' / ')}`)
    }
    const missingMeta = [!hasTitleDesc && 'meta description', !hasOg && 'OpenGraph(og:image)', !hasJsonLd && 'JSON-LD(SoftwareApplication)'].filter(Boolean)
    if (missingMeta.length) {
      gaps.push(`落地页 SEO/GEO 元数据待补：${missingMeta.join('、')}`)
    }

    // robots.txt & sitemap.xml
    const robotsFile = files.find((f) => /(^|\/)robots\.txt$/i.test(f.rel))
    const sitemapFile = files.find((f) => /(^|\/)sitemap\.xml$/i.test(f.rel))
    if (robotsFile) {
      const blocked = robotsBlocksAiBots(safeRead(robotsFile.full))
      if (blocked.length === 0) {
        score += 0.75
        evidence.push(`robots.txt（${robotsFile.rel}）放行主流 AI 爬虫`)
      } else {
        gaps.push(`robots.txt 屏蔽了 AI 爬虫：${blocked.join(', ')}`)
      }
    } else {
      gaps.push('缺少 robots.txt（建议在官网根目录显式放行 GPTBot / ClaudeBot / PerplexityBot）')
    }
    if (sitemapFile) {
      score += 0.75
      evidence.push(`sitemap.xml：${sitemapFile.rel}`)
    } else {
      gaps.push('缺少 sitemap.xml（影响 Google/Bing/AI 索引收录）')
    }

    // 商业转化/下载路径（README 或官网 HTML 含下载/安装/定价/试用 CTA）
    const readmeText = files.filter((f) => /^readme(\.zh|\.en)?\.md$/i.test(f.name)).map((f) => safeRead(f.full, 40_000)).join('\n')
    const hasCta = /(download|下载|安装|pricing|定价|免费试用|releases\/latest|\.dmg|\.exe|快速开始|quick start)/i.test(htmlCorpus + '\n' + readmeText)
    if (hasCta) {
      score += 1.5
      evidence.push('具备清晰的下载/安装/转化指引')
    } else {
      gaps.push('缺少清晰的下载、安装或商业化转化入口 CTA')
    }

    return {
      key: 'geo', name: 'GEO',
      score: normalizeDim(score, unv),
      unverifiable: unv,
      evidence, gaps, manual,
    }
  })()

  const dims = [funcDim, perfDim, uiDim, geoDim]
  const validDims = dims.filter((d) => d.score != null)
  const total = validDims.length
    ? Math.round((validDims.reduce((s, d) => s + d.score, 0) / validDims.length) * 10) / 10
    : null
  const band = bandOf(total)

  return {
    type: 'app',
    project: projectName,
    path: root,
    stack,
    homepage: detectedUrl,
    score: total,
    band: band.label,
    scoreHint: band.hint,
    dims,
    auditedAt: new Date().toISOString(),
  }
}

export function formatAppReportMarkdown(report) {
  const lines = [
    `# ${report.project} — 商业化 App 四维质检报告`,
    '',
    `- **综合评分**：${report.score != null ? `${report.score} / 10` : '无法核实'}（${report.band}）`,
    `- **技术栈**：${report.stack.join(' / ')}`,
    `- **官网入口**：${report.homepage || '未配置'}`,
    `- **核验时间**：${report.auditedAt}`,
    '',
    '| 维度 | 得分 | 关键证据 | 最值得修的一件事 |',
    '|---|---:|---|---|',
  ]
  for (const d of report.dims) {
    const sc = d.score == null ? '无法核实' : `${d.score}`
    const ev = (d.evidence || []).slice(0, 2).join('；') || '—'
    const topGap = (d.gaps || [])[0] || '当前规则项已齐备'
    lines.push(`| ${d.name} | ${sc} | ${ev} | ${topGap} |`)
  }
  const allGaps = report.dims.flatMap((d) => (d.gaps || []).map((g) => `- **[${d.name}]** ${g}`))
  if (allGaps.length) {
    lines.push('', '## 整改清单', '', ...allGaps)
  }
  const allManual = report.dims.flatMap((d) => (d.manual || []).map((m) => `- **[${d.name}]** ${m}`))
  if (allManual.length) {
    lines.push('', '## 需人工 / 真机复核项', '', ...allManual)
  }
  return lines.join('\n') + '\n'
}

export async function auditLocalAppsBatch(parentDir, { exclude = [], live = false } = {}) {
  const root = resolve(parentDir)
  const skip = new Set(exclude)
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !skip.has(d.name) && !d.name.includes('-wt-'))
    .map((d) => join(root, d.name))
    .filter((full) =>
      existsSync(join(full, 'package.json'))
      || existsSync(join(full, 'desktop', 'package.json'))
      || existsSync(join(full, 'desktop', 'src-tauri', 'Cargo.toml'))
      || existsSync(join(full, 'frontend', 'package.json'))
      || existsSync(join(full, 'web', 'package.json'))
      || existsSync(join(full, 'Cargo.toml'))
      || existsSync(join(full, 'rust', 'Cargo.toml'))
      || existsSync(join(full, 'pyproject.toml'))
      || existsSync(join(full, 'go.mod'))
      || existsSync(join(full, 'backend', 'go.mod'))
      || existsSync(join(full, 'Package.swift'))
      || readdirSync(full).some((n) => n.endsWith('.xcodeproj') || n.endsWith('.swift'))
    )
    .sort()

  const reports = []
  for (const d of dirs) {
    reports.push(await auditLocalApp(d, { live }))
  }
  reports.sort((a, b) => (a.score ?? -1) - (b.score ?? -1)) // 低分优先，先暴露最需要修的短板
  return reports
}
