#!/usr/bin/env node

import path from 'path';
import { init, switchAgent, endTurn, status, log, dashboard, loadAgents } from '../src/core/orchestra.js';

const args = process.argv.slice(2);
const command = args[0];
const projectDir = process.cwd();

const HELP = `
\x1b[35m  🎵 Orchestra AI\x1b[0m — AI Agent Orchestrator
\x1b[35m  ════════════════════════════════════════\x1b[0m

  One project. Multiple AI brains. Seamless handoffs.

  \x1b[1mCommands:\x1b[0m

    \x1b[36morchestra init [name]\x1b[0m         Initialize Orchestra in current folder
    \x1b[36morchestra switch <agent>\x1b[0m      Switch to an agent (prepare + launch)
    \x1b[36morchestra end-turn [summary]\x1b[0m  End the current agent's turn
    \x1b[36morchestra status\x1b[0m              Show project & agent status
    \x1b[36morchestra log\x1b[0m                 Show full turn history
    \x1b[36morchestra dashboard\x1b[0m           Open the web dashboard
    \x1b[36morchestra agents\x1b[0m              List available agents

  \x1b[1mAgents:\x1b[0m

    \x1b[33mclaude\x1b[0m    Claude Code (Anthropic)
    \x1b[33mcodex\x1b[0m     OpenAI Codex CLI
    \x1b[33mgemini\x1b[0m    Gemini CLI (Google)

  \x1b[1mExamples:\x1b[0m

    $ cd my-project
    $ orchestra init "My SaaS App"
    $ orchestra switch claude
    \x1b[2m  ... work with Claude Code ...\x1b[0m
    $ orchestra end-turn "Built auth system"
    $ orchestra switch gemini
    \x1b[2m  ... Gemini picks up where Claude left off ...\x1b[0m

`;

async function main() {
  switch (command) {
    case 'init':
      init(projectDir, args[1]);
      break;

    case 'switch':
    case 'sw':
      if (!args[1]) {
        console.log('\x1b[31m✗  Specify an agent: orchestra switch <claude|codex|gemini>\x1b[0m');
        break;
      }
      switchAgent(projectDir, args[1]);
      break;

    case 'end-turn':
    case 'end':
    case 'done':
      endTurn(projectDir, args.slice(1).join(' ') || null);
      break;

    case 'status':
    case 'st':
      status(projectDir);
      break;

    case 'log':
      log(projectDir);
      break;

    case 'dashboard':
    case 'dash':
      await dashboard(projectDir, args[1] ? parseInt(args[1]) : 4321);
      break;

    case 'agents':
      const agents = loadAgents();
      console.log('');
      console.log('\x1b[35m  Available Agents:\x1b[0m');
      console.log('');
      for (const a of Object.values(agents)) {
        console.log(`  \x1b[36m${a.shortName}\x1b[0m  ${a.name.padEnd(18)} \x1b[33m${a.command}\x1b[0m`);
        console.log(`      ${a.description}`);
        console.log(`      Strengths: ${a.strengths.join(', ')}`);
        console.log('');
      }
      break;

    case 'help':
    case '--help':
    case '-h':
    case undefined:
      console.log(HELP);
      break;

    default:
      console.log(`\x1b[31m✗  Unknown command: "${command}"\x1b[0m`);
      console.log('   Run \x1b[36morchestra help\x1b[0m for usage.');
  }
}

main().catch(err => {
  console.error('\x1b[31mError:\x1b[0m', err.message);
  process.exit(1);
});
