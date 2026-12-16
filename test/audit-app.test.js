import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditLocalApp, auditLocalAppsBatch, formatAppReportMarkdown } from '../server/audit-app.js'

describe('auditLocalApp (commercial closed-source 4-dim engine)', () => {
  test('scores a well-equipped commercial desktop/web app across func, perf, ui, geo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scorecard-app-good-'))
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true })
      mkdirSync(join(dir, 'src'), { recursive: true })
      mkdirSync(join(dir, 'test'), { recursive: true })
      mkdirSync(join(dir, 'dist'), { recursive: true })
      mkdirSync(join(dir, 'site'), { recursive: true })

      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'demo-app',
        homepage: 'https://demo.example.com',
        dependencies: { vue: '^3.5.0' },
      }))
      writeFileSync(join(dir, 'package-lock.json'), '{}')
      writeFileSync(join(dir, 'tsconfig.json'), '{}')
      writeFileSync(join(dir, 'CHANGELOG.md'), '# Changelog\n## 1.0.0')
      writeFileSync(join(dir, 'AGENTS.md'), '# Agents\nbuild & test')
      writeFileSync(join(dir, 'llms.txt'), '# Demo App\n> Commercial desktop app\n')
      writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), 'uses: webkubor/app-ci/.github/workflows/ui-visual-gate.yml@v1.3.0\nrun: npm test')
      writeFileSync(join(dir, 'test', 'app.test.js'), 'test("ok", () => {})')
      writeFileSync(join(dir, 'src', 'app.css'), ':root { --accent: #0a6b46; color-scheme: light dark; } @media (prefers-color-scheme: dark) {}')
      writeFileSync(join(dir, 'src', 'app.js'), 'export function feedbackSubmit() { return "/v1/feedback/submit /v1/analytics/events tauri-plugin-updater notifyToast"; }')
      writeFileSync(join(dir, 'dist', 'bundle.js'), 'console.log("hello world");'.repeat(20))
      writeFileSync(join(dir, 'site', 'index.html'), '<!doctype html><html><head><title>Demo</title><meta name="viewport" content="width=device-width"><meta name="description" content="Demo"><meta property="og:image" content="/og.png"><script type="application/ld+json">{}</script></head><body><a aria-label="Download" href="/releases/latest">下载</a></body></html>')
      writeFileSync(join(dir, 'site', 'robots.txt'), 'User-agent: *\nAllow: /\n')
      writeFileSync(join(dir, 'site', 'sitemap.xml'), '<urlset></urlset>')

      const report = await auditLocalApp(dir)
      expect(report.type).toBe('app')
      expect(report.dims.map((d) => d.key)).toEqual(['func', 'perf', 'ui', 'geo'])
      expect(report.score).toBeGreaterThanOrEqual(9)
      const md = formatAppReportMarkdown(report)
      expect(md).toContain('商业化 App 四维质检报告')
      expect(md).toContain('| 功能 |')
      expect(md).toContain('| GEO |')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('marks unbuilt bundle as unverifiable instead of 0 and exposes real gaps', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scorecard-app-bare-'))
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'bare-app', dependencies: {} }))
      writeFileSync(join(dir, 'src', 'index.html'), '<html><body>hello</body></html>')

      const report = await auditLocalApp(dir)
      const perf = report.dims.find((d) => d.key === 'perf')
      const geo = report.dims.find((d) => d.key === 'geo')
      expect(perf.unverifiable).toBeGreaterThanOrEqual(3)
      expect(geo.gaps.some((g) => g.includes('llms.txt'))).toBe(true)
      expect(geo.gaps.some((g) => g.includes('sitemap.xml'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('auditLocalAppsBatch scans desktop/ subpackage apps and skips worktrees', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'scorecard-batch-'))
    try {
      mkdirSync(join(parent, 'app-a'), { recursive: true })
      mkdirSync(join(parent, 'app-desktop', 'desktop'), { recursive: true })
      mkdirSync(join(parent, 'app-a-wt-tmp'), { recursive: true })
      writeFileSync(join(parent, 'app-a', 'package.json'), '{"name":"app-a"}')
      writeFileSync(join(parent, 'app-desktop', 'desktop', 'package.json'), '{"name":"app-desktop"}')
      writeFileSync(join(parent, 'app-a-wt-tmp', 'package.json'), '{"name":"app-a-wt"}')
      const list = await auditLocalAppsBatch(parent)
      expect(list.map((r) => r.project).sort()).toEqual(['app-a', 'app-desktop'])
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  test('detects website/index.html metadata, skips doc snapshots, and prefers dist/web over dist/server', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scorecard-app-cal-'))
    try {
      mkdirSync(join(dir, 'website'), { recursive: true })
      mkdirSync(join(dir, '.ui-snapshots'), { recursive: true })
      mkdirSync(join(dir, 'docs', 'assets'), { recursive: true })
      mkdirSync(join(dir, 'dist', 'server'), { recursive: true })
      mkdirSync(join(dir, 'dist', 'web'), { recursive: true })

      writeFileSync(join(dir, 'package.json'), JSON.stringify({
        name: 'cal-app',
        homepage: 'https://github.com/org/cal-app#readme',
      }))
      writeFileSync(join(dir, 'README.md'), 'Updates: `https://cal.example.com/updates/latest.json`\n')
      writeFileSync(join(dir, 'website', 'index.html'), '<!doctype html><html><head><title>Cal</title><link rel="canonical" href="https://cal.example.com/"><meta name="description" content="desc"><meta property="og:image" content="/og.png"><script type="application/ld+json">{}</script></head><body><a href="/download">下载</a></body></html>')
      // 非分发目录大图（不该误报）
      writeFileSync(join(dir, '.ui-snapshots', 'snap.png'), Buffer.alloc(600 * 1024, 1))
      writeFileSync(join(dir, 'docs', 'assets', 'doc.png'), Buffer.alloc(600 * 1024, 1))
      // 后端大 bundle 与前端小 bundle 并存时，只统计 dist/web
      writeFileSync(join(dir, 'dist', 'server', 'index.js'), 'x'.repeat(2 * 1024 * 1024))
      writeFileSync(join(dir, 'dist', 'web', 'app.js'), 'console.log("small");')

      const report = await auditLocalApp(dir)
      expect(report.homepage).toBe('https://cal.example.com/')
      const perf = report.dims.find((d) => d.key === 'perf')
      const geo = report.dims.find((d) => d.key === 'geo')
      expect(perf.gaps.some((g) => g.includes('大图'))).toBe(false)
      expect(perf.evidence.some((e) => e.includes('轻量'))).toBe(true)
      expect(geo.evidence.some((e) => e.includes('JSON-LD'))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
