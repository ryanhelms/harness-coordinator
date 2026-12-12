import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(process.cwd(), '..');

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (/\.(?:ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Wave 2 SPI decoupling & version parity', () => {
  it('has zero remaining agent-bus cache crawl, CLI flags, or private inbox FS coupling in runtime sources', () => {
    const runtimeFiles = [
      ...collectTsFiles(path.join(REPO_ROOT, 'hooks')),
      ...collectTsFiles(path.join(REPO_ROOT, 'lib')),
      ...collectTsFiles(path.join(REPO_ROOT, 'views')),
    ];
    expect(runtimeFiles.length).toBeGreaterThan(10);

    const forbidden = [
      /\.claude\/plugins\/cache\/[^'"\s]*agent-bus/,
      /plugins\/cache/,
      /\binboxDir\b/,
      /\bbusRoot\b/,
      /\bAGENT_BUS_ROOT\b/,
      /\bAGENT_BUS_CONFIG\b/,
      /\bAGENT_BUS_AGENT\b/,
      /--needs\s+ack/,
    ];

    const hits: string[] = [];
    for (const file of runtimeFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const re of forbidden) {
        if (re.test(content)) {
          hits.push(`${path.relative(REPO_ROOT, file)} matched ${re.source}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('keeps 0.2.1 version parity across plugin manifest, capabilities.json, site, and changelog', () => {
    const pluginJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude-plugin/plugin.json'), 'utf8')) as { version: string };
    const capsJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'capabilities.json'), 'utf8')) as {
      version: string;
      consumes: Array<{ contract: string }>;
      subscribes: Array<{ contract: string; events: string[] }>;
    };
    const siteJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'site/plugin.site.json'), 'utf8')) as { version: string };
    const sitePkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'site/package.json'), 'utf8')) as { version: string };
    const changelog = fs.readFileSync(path.join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');

    expect(pluginJson.version).toBe('0.2.1');
    expect(capsJson.version).toBe('0.2.1');
    expect(siteJson.version).toBe('0.2.1');
    expect(sitePkg.version).toBe('0.2.1');
    expect(changelog).toContain('## 0.2.1');
    expect(capsJson.consumes.map((c) => c.contract)).toEqual(['agent-messaging@1', 'harness-discovery@1', 'agent-invocation@0.1']);
    expect(capsJson.subscribes).toEqual([{ contract: 'agent-messaging@1', events: ['message.received'] }]);
  });
});
