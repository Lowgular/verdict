// The browser the agent is given. It is a setting, not part of the convention: the prompts folder, the brief
// and the viewer never name a browser tool. What the agent gets is an MCP config file:
//
//   VERDICT_BROWSER_MCP (environment or .env) = the path of an MCP config JSON file of yours, used as it is;
//   otherwise the default below, written to a temporary file for each agent.
//
// Each agent starts its own server from the config, so agents running side by side do not share a page.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { NAME, setting, usageError } from '../server/config.mjs';

const require = createRequire(import.meta.url);
/** Playwright's MCP server, as verdict pins it (package.json): the same version records every run, and the
 *  trace viewer of `view features` is the one of the Playwright it records with. */
const MCP_DIR = path.dirname(require.resolve('@playwright/mcp/package.json'));
export const MCP_CLI = path.join(MCP_DIR, 'cli.js');
export const MCP_VERSION = require('@playwright/mcp/package.json').version;
/** The trace viewer of that Playwright: a static web app that opens a trace's zip. */
export const TRACE_VIEWER = path.join(path.dirname(createRequire(path.join(MCP_DIR, 'package.json')).resolve('playwright-core/package.json')), 'lib', 'vite', 'traceViewer');
const mcp = (...args) => ({ command: process.execPath, args: [MCP_CLI, ...args] });
/** verdict's secrets proxy (mcp-secrets.mjs) in front of Playwright's MCP server: the config names only the files. */
export const SECRETS_PROXY = path.join(path.dirname(new URL(import.meta.url).pathname), 'mcp-secrets.mjs');
const guarded = (secrets, server, log = '') => (secrets?.files.length
  ? { command: process.execPath, args: [SECRETS_PROXY, '--secrets', secrets.files.join(','), ...(secrets.pairs.length ? ['--pairs', secrets.pairs.map((p) => p.join(':')).join(',')] : []), ...(log ? ['--log', log] : []), '--', server.command, ...server.args] }
  : server);

/** The default: Playwright's MCP server (verdict's own), headless, with a profile of its own, saving into the screenshot's folder. */
export function defaultBrowser(out) {
  return { mcpServers: { browser: mcp('--headless', '--isolated', '--viewport-size', '1920,1080', '--output-dir', out) } };
}

/**
 * The browser of one agent.
 * @param {string} out where that agent's pictures go
 * @returns {{ from: string, config: object, tools: string[], file: (dry?: boolean) => string, done: () => void }}
 *   tools: what the agent is allowed of it (every tool of every server of the config);
 *   file(): the config's path — the given one, or a temporary one written now; done() removes that.
 */
export function browserFor(out, env = process.env) {
  const given = setting('VERDICT_BROWSER_MCP', env);
  let config = defaultBrowser(out), fixed = null;
  if (given) {
    fixed = path.resolve(given);
    try { config = JSON.parse(fs.readFileSync(fixed, 'utf8')); } catch (e) { throw usageError(`VERDICT_BROWSER_MCP: ${fixed} cannot be read as JSON (${e.code ?? e.message})`); }
    if (!config?.mcpServers || typeof config.mcpServers !== 'object' || !Object.keys(config.mcpServers).length) throw usageError(`VERDICT_BROWSER_MCP: ${fixed} has no "mcpServers"`);
  }
  let tmp = null;
  return {
    from: fixed ? `VERDICT_BROWSER_MCP (${fixed})` : 'the default',
    config,
    tools: Object.keys(config.mcpServers).map((server) => `mcp__${server}`),
    file() {
      if (fixed) return fixed;
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-browser-`));
      fs.writeFileSync(path.join(tmp, 'mcp.json'), JSON.stringify(config, null, 2));
      return path.join(tmp, 'mcp.json');
    },
    done() { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); },
  };
}

/** The name of a person's browser server: the login, made fit for a tool's name ("keith.ryan" -> browser_keith_ryan, "user-1" -> browser_user_1). */
export const serverOf = (person) => `browser_${person.replace(/[^A-Za-z0-9_]/g, '_')}`;

/**
 * A browser per person, for one scenario: Playwright's MCP server, headless (with headed, in a window) and isolated, one per person, each
 * saving its files into <out>/.tmp/<person>/ — its trace too, with the devtools tools (start and stop tracing)
 * the tester is told to use, a group per step in it; with video, a video too, into <out>/video/<person>/.
 * VERDICT_BROWSER_MCP, when set, is used as it is instead (and then the people share what it gives).
 * @param {string} out the scenario's folder
 * @param {string[]} people the logins of app.md; none: one browser, "browser"
 * @returns {{ from, config, tools, people: Array<{ person, server }>, file: () => string, done: () => void }}
 */
export function peopleBrowsers(out, people, env = process.env, { video = false, headed = false, network = null, secrets = null, httpCredentials = null, images = '' } = {}) {
  const given = setting('VERDICT_BROWSER_MCP', env);
  if (given) {
    const b = browserFor(out, env);
    return { ...b, people: Object.keys(b.config.mcpServers).map((server) => ({ person: server, server })) };
  }
  const who = people.length ? people : ['browser'];
  let tmp = null;
  // The window a scenario is played in: VERDICT_VIEWPORT=<width>x<height>, else 1280x720. A frame is a picture of
  // it, so a smaller window is a smaller picture, and one a person can read at the size the viewer shows it.
  const asked = /^(\d{3,4})\s*[x,]\s*(\d{3,4})$/.exec(setting('VERDICT_VIEWPORT'));
  const size = asked ? { width: Number(asked[1]), height: Number(asked[2]) } : { width: 1280, height: 720 };
  const playwright = (person) => ({
    browser: {
      browserName: 'chromium', isolated: true,
      launchOptions: { headless: !headed },
      contextOptions: { viewport: size, ...(httpCredentials ? { httpCredentials } : {}), ...(video ? { recordVideo: { dir: path.join(out, 'video', person), size } } : {}) },
    },
    outputDir: path.join(out, '.tmp', person),
    capabilities: ['devtools'],
    ...(network && (network.blockedOrigins.length || network.allowedOrigins.length) ? { network } : {}),
    // a picture can show a value the proxy cannot take out: with secrets, frames are saved but not sent to the tester
    ...((images || (secrets?.files.length ? 'omit' : '')) === 'omit' ? { imageResponses: 'omit' } : {}),
  });
  const list = who.map((person) => ({ person, server: person === 'browser' ? 'browser' : serverOf(person) }));
  const config = { mcpServers: Object.fromEntries(list.map(({ person, server }) => [server, guarded(secrets, mcp('--config', `<${person}'s Playwright config>`))])) };
  return {
    from: `the default: Playwright's MCP server ${MCP_VERSION}, one per person, each recording a trace`,
    config,
    tools: list.map(({ server }) => `mcp__${server}`),
    people: list,
    playwright,
    file() {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-browsers-`));
      const servers = {};
      for (const { person, server } of list) {
        const pw = path.join(tmp, `${server}.json`);
        fs.writeFileSync(pw, JSON.stringify(playwright(person), null, 2));
        fs.mkdirSync(path.join(out, '.tmp', person), { recursive: true });
        servers[server] = guarded(secrets, mcp('--config', pw), path.join(out, `secrets-${person}.log`));
      }
      fs.writeFileSync(path.join(tmp, 'mcp.json'), JSON.stringify({ mcpServers: servers }, null, 2));
      return path.join(tmp, 'mcp.json');
    },
    done() { if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); },
  };
}
