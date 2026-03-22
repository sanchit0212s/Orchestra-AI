import fs from 'fs';
import path from 'path';
import http from 'http';
import { execSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AGENTS_DIR = path.join(__dirname, '..', 'agents');

const ORCHESTRA_DIR = '.orchestra';
const CONFIG_FILE = 'config.json';
const STATE_FILE = 'state.json';
const BRIEFING_FILE = 'briefing.md';

// ── Agent Registry ──────────────────────────────────────────

export function loadAgents() {
  const agents = {};
  const files = fs.readdirSync(AGENTS_DIR).filter(f => f.endsWith('.json'));
  for (const file of files) {
    const agent = JSON.parse(fs.readFileSync(path.join(AGENTS_DIR, file), 'utf8'));
    agents[agent.id] = agent;
  }
  return agents;
}

export function findAgent(query) {
  const agents = loadAgents();
  const q = query.toLowerCase();
  // Match by id, name, shortName, or command
  for (const agent of Object.values(agents)) {
    if (
      agent.id.toLowerCase() === q ||
      agent.name.toLowerCase() === q ||
      agent.shortName.toLowerCase() === q ||
      agent.command.toLowerCase() === q
    ) {
      return agent;
    }
  }
  // Partial match
  for (const agent of Object.values(agents)) {
    if (
      agent.id.toLowerCase().includes(q) ||
      agent.name.toLowerCase().includes(q)
    ) {
      return agent;
    }
  }
  return null;
}

// ── Paths ───────────────────────────────────────────────────

function orchestraPath(projectDir, ...parts) {
  return path.join(projectDir, ORCHESTRA_DIR, ...parts);
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

// ── Config & State ──────────────────────────────────────────

function readJSON(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJSON(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n');
}

function getConfig(projectDir) {
  return readJSON(orchestraPath(projectDir, CONFIG_FILE));
}

function getState(projectDir) {
  return readJSON(orchestraPath(projectDir, STATE_FILE));
}

function setState(projectDir, state) {
  writeJSON(orchestraPath(projectDir, STATE_FILE), state);
}

// ── Git Helpers ─────────────────────────────────────────────

function isGitRepo(projectDir) {
  return fs.existsSync(path.join(projectDir, '.git'));
}

function gitDiffSummary(projectDir, since) {
  try {
    const result = execSync(
      `git log --oneline --since="${since}" --stat`,
      { cwd: projectDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
    return result.trim() || 'No git changes recorded.';
  } catch {
    return 'Git not available or no commits since last turn.';
  }
}

function gitCommit(projectDir, message) {
  try {
    execSync('git add -A', { cwd: projectDir, stdio: 'pipe' });
    execSync(`git commit -m "${message}" --allow-empty`, {
      cwd: projectDir, stdio: 'pipe'
    });
    return true;
  } catch {
    return false;
  }
}

// ── INIT ────────────────────────────────────────────────────

export function init(projectDir, projectName) {
  const oDir = orchestraPath(projectDir);
  if (fs.existsSync(oDir)) {
    console.log('\x1b[33m⚠  Orchestra is already initialized in this project.\x1b[0m');
    return false;
  }

  ensureDir(orchestraPath(projectDir, 'reports'));
  ensureDir(orchestraPath(projectDir, 'turns'));
  ensureDir(orchestraPath(projectDir, 'agents'));

  const name = projectName || path.basename(projectDir);

  const config = {
    projectName: name,
    createdAt: new Date().toISOString(),
    agents: Object.keys(loadAgents()),
  };
  writeJSON(orchestraPath(projectDir, CONFIG_FILE), config);

  const state = {
    currentAgent: null,
    currentTurn: 0,
    totalTurns: 0,
    isActive: false,
    lastActivity: null,
  };
  setState(projectDir, state);

  // Copy agent profiles into project
  const agents = loadAgents();
  for (const agent of Object.values(agents)) {
    writeJSON(orchestraPath(projectDir, 'agents', `${agent.id}.json`), {
      ...agent,
      turnsPlayed: 0,
      linesContributed: 0,
      lastActive: null,
    });
  }

  // Create initial report template
  const reportTemplate = `# Orchestra AI — Update Report Template

## What I Did This Turn
- [ ] Task 1
- [ ] Task 2

## Files Modified
- \`path/to/file\` — description of change

## Decisions Made
- Decision 1: rationale

## Known Issues
- None

## Recommendations for Next Agent
- Suggestion for what to work on next
`;
  fs.writeFileSync(orchestraPath(projectDir, 'report-template.md'), reportTemplate);

  console.log(`\x1b[32m✓  Orchestra initialized for "${name}"\x1b[0m`);
  console.log(`   Created .orchestra/ with config, state, and agent profiles.`);
  console.log(`\n   Next: run \x1b[36morchestra switch claude\x1b[0m to start your first turn.`);
  return true;
}

// ── SWITCH ──────────────────────────────────────────────────

export function switchAgent(projectDir, agentQuery) {
  const config = getConfig(projectDir);
  if (!config) {
    console.log('\x1b[31m✗  No Orchestra project found. Run "orchestra init" first.\x1b[0m');
    return false;
  }

  const agent = findAgent(agentQuery);
  if (!agent) {
    console.log(`\x1b[31m✗  Unknown agent: "${agentQuery}"\x1b[0m`);
    console.log('   Available agents:');
    const agents = loadAgents();
    for (const a of Object.values(agents)) {
      console.log(`   - \x1b[36m${a.id}\x1b[0m (${a.name}) → \x1b[33m${a.command}\x1b[0m`);
    }
    return false;
  }

  const state = getState(projectDir);

  // If there's an active agent, end their turn first
  if (state.isActive && state.currentAgent) {
    console.log(`\x1b[33m⚠  Ending ${state.currentAgent}'s turn first...\x1b[0m`);
    endTurn(projectDir, 'Auto-ended: switched to another agent');
  }

  // Increment turn
  state.currentTurn = state.totalTurns + 1;
  state.totalTurns = state.currentTurn;
  state.currentAgent = agent.id;
  state.isActive = true;
  state.lastActivity = new Date().toISOString();
  setState(projectDir, state);

  // Update agent profile
  const agentProfilePath = orchestraPath(projectDir, 'agents', `${agent.id}.json`);
  if (fs.existsSync(agentProfilePath)) {
    const profile = readJSON(agentProfilePath);
    profile.turnsPlayed = (profile.turnsPlayed || 0) + 1;
    profile.lastActive = new Date().toISOString();
    writeJSON(agentProfilePath, profile);
  }

  // Record turn start
  const turnData = {
    turn: state.currentTurn,
    agent: agent.id,
    agentName: agent.name,
    startedAt: new Date().toISOString(),
    endedAt: null,
    report: null,
    status: 'active',
  };
  writeJSON(
    orchestraPath(projectDir, 'turns', `turn-${String(state.currentTurn).padStart(3, '0')}-${agent.id}.json`),
    turnData
  );

  // Generate briefing
  const briefing = generateBriefing(projectDir, agent, state);
  fs.writeFileSync(orchestraPath(projectDir, BRIEFING_FILE), briefing);

  // Write agent-specific instruction file
  writeAgentInstructions(projectDir, agent, briefing);

  // Create empty report file for this turn
  const reportPath = orchestraPath(
    projectDir,
    'reports',
    `${agent.name.replace(/\s+/g, '')}_${config.projectName.replace(/\s+/g, '-')}.md`
  );
  if (!fs.existsSync(reportPath)) {
    const template = fs.readFileSync(orchestraPath(projectDir, 'report-template.md'), 'utf8');
    fs.writeFileSync(reportPath, template.replace('Update Report Template', `${agent.name} — Turn ${state.currentTurn}`));
  }

  console.log('');
  console.log(`\x1b[32m┌─────────────────────────────────────────────┐\x1b[0m`);
  console.log(`\x1b[32m│\x1b[0m  🎵 Orchestra AI — Agent Switch              \x1b[32m│\x1b[0m`);
  console.log(`\x1b[32m├─────────────────────────────────────────────┤\x1b[0m`);
  console.log(`\x1b[32m│\x1b[0m  Turn:   #${state.currentTurn}                                \x1b[32m│\x1b[0m`);
  console.log(`\x1b[32m│\x1b[0m  Agent:  ${agent.name.padEnd(34)} \x1b[32m│\x1b[0m`);
  console.log(`\x1b[32m│\x1b[0m  Brain:  ${agent.description.slice(0, 34).padEnd(34)} \x1b[32m│\x1b[0m`);
  console.log(`\x1b[32m├─────────────────────────────────────────────┤\x1b[0m`);
  console.log(`\x1b[32m│\x1b[0m  Briefing written to:                       \x1b[32m│\x1b[0m`);
  console.log(`\x1b[32m│\x1b[0m    .orchestra/briefing.md                    \x1b[32m│\x1b[0m`);
  console.log(`\x1b[32m│\x1b[0m    ${agent.instructionFile.padEnd(40)} \x1b[32m│\x1b[0m`);
  console.log(`\x1b[32m└─────────────────────────────────────────────┘\x1b[0m`);
  console.log('');
  console.log(`  \x1b[36mLaunching ${agent.name}...\x1b[0m`);
  console.log(`  \x1b[2mWhen done, run: \x1b[0m\x1b[33morchestra end-turn\x1b[0m`);
  console.log('');

  // Launch the agent
  launchAgent(projectDir, agent);

  return true;
}

// ── BRIEFING GENERATOR ──────────────────────────────────────

function generateBriefing(projectDir, agent, state) {
  const config = getConfig(projectDir);
  let briefing = `# Orchestra AI — Briefing for ${agent.name}\n`;
  briefing += `**Project:** ${config.projectName}\n`;
  briefing += `**Turn:** #${state.currentTurn}\n`;
  briefing += `**Date:** ${new Date().toLocaleString()}\n\n`;

  briefing += `---\n\n`;
  briefing += `## IMPORTANT: You are part of an AI agent orchestra.\n`;
  briefing += `Multiple AI agents take turns working on this project. `;
  briefing += `Below is context from previous turns so you can continue seamlessly.\n\n`;

  // Gather previous reports
  const reportsDir = orchestraPath(projectDir, 'reports');
  if (fs.existsSync(reportsDir)) {
    const reports = fs.readdirSync(reportsDir).filter(f => f.endsWith('.md'));
    if (reports.length > 0) {
      briefing += `## Previous Update Reports\n\n`;
      for (const reportFile of reports) {
        const content = fs.readFileSync(path.join(reportsDir, reportFile), 'utf8');
        // Only include if it has actual content (not just template)
        if (!content.includes('Task 1') || content.length > 500) {
          briefing += `### ${reportFile.replace('.md', '')}\n`;
          briefing += content + '\n\n';
        }
      }
    }
  }

  // Gather recent turn history
  const turnsDir = orchestraPath(projectDir, 'turns');
  if (fs.existsSync(turnsDir)) {
    const turnFiles = fs.readdirSync(turnsDir)
      .filter(f => f.endsWith('.json'))
      .sort()
      .slice(-5); // Last 5 turns

    if (turnFiles.length > 0) {
      briefing += `## Recent Turn History\n\n`;
      for (const tf of turnFiles) {
        const turn = readJSON(path.join(turnsDir, tf));
        const status = turn.status === 'active' ? '🟢 ACTIVE' : '✅ Done';
        briefing += `- **Turn #${turn.turn}** — ${turn.agentName} [${status}] — ${turn.startedAt}\n`;
        if (turn.report) {
          briefing += `  Summary: ${turn.report}\n`;
        }
      }
      briefing += '\n';
    }
  }

  // Git changes since last turn by this agent
  if (isGitRepo(projectDir)) {
    const agentProfile = readJSON(orchestraPath(projectDir, 'agents', `${agent.id}.json`));
    if (agentProfile?.lastActive) {
      briefing += `## Changes Since Your Last Turn\n\n`;
      briefing += '```\n';
      briefing += gitDiffSummary(projectDir, agentProfile.lastActive);
      briefing += '\n```\n\n';
    }
  }

  briefing += `---\n\n`;
  briefing += `## Your Task\n`;
  briefing += `Work on whatever the user asks you to do. When you're done, please update your report at:\n`;
  briefing += `\`.orchestra/reports/${agent.name.replace(/\s+/g, '')}_${config.projectName.replace(/\s+/g, '-')}.md\`\n\n`;
  briefing += `Include: what you did, files modified, decisions made, known issues, and recommendations for the next agent.\n`;

  return briefing;
}

// ── AGENT INSTRUCTION FILES ─────────────────────────────────

function writeAgentInstructions(projectDir, agent, briefing) {
  const instructionPath = path.join(projectDir, agent.instructionFile);

  // Preserve existing content and append/update orchestra section
  let existing = '';
  if (fs.existsSync(instructionPath)) {
    existing = fs.readFileSync(instructionPath, 'utf8');
    // Remove previous orchestra section if present
    const marker = '# === ORCHESTRA AI BRIEFING ===';
    const idx = existing.indexOf(marker);
    if (idx !== -1) {
      existing = existing.substring(0, idx).trimEnd();
    }
  }

  const orchestraSection = `\n\n# === ORCHESTRA AI BRIEFING ===\n# This section is auto-generated by Orchestra AI. Do not edit manually.\n\n${briefing}`;

  fs.writeFileSync(instructionPath, existing + orchestraSection);
}

// ── LAUNCH AGENT ────────────────────────────────────────────

function launchAgent(projectDir, agent) {
  try {
    // Check if agent is installed
    execSync(`which ${agent.command}`, { stdio: 'pipe' });
  } catch {
    console.log(`\x1b[33m⚠  "${agent.command}" not found in PATH.\x1b[0m`);
    console.log(`   Install it first, then run: \x1b[36m${agent.command}\x1b[0m`);
    console.log(`   Orchestra has prepared the briefing — the agent will read it when launched.`);
    return;
  }

  // Launch agent as an interactive subprocess
  const child = spawn(agent.command, [], {
    cwd: projectDir,
    stdio: 'inherit',
    shell: true,
  });

  child.on('close', (code) => {
    console.log('');
    console.log(`\x1b[36m  ${agent.name} exited (code ${code}).\x1b[0m`);
    console.log(`  Run \x1b[33morchestra end-turn\x1b[0m to record this turn.`);
  });
}

// ── END TURN ────────────────────────────────────────────────

export function endTurn(projectDir, reportSummary) {
  const config = getConfig(projectDir);
  const state = getState(projectDir);

  if (!state || !state.isActive) {
    console.log('\x1b[33m⚠  No active turn to end.\x1b[0m');
    return false;
  }

  const agent = findAgent(state.currentAgent);
  const turnFile = orchestraPath(
    projectDir, 'turns',
    `turn-${String(state.currentTurn).padStart(3, '0')}-${state.currentAgent}.json`
  );

  // Update turn record
  if (fs.existsSync(turnFile)) {
    const turnData = readJSON(turnFile);
    turnData.endedAt = new Date().toISOString();
    turnData.status = 'completed';
    turnData.report = reportSummary || 'No summary provided.';

    // Calculate files changed via git
    if (isGitRepo(projectDir)) {
      try {
        const diff = execSync('git diff --stat HEAD', {
          cwd: projectDir, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']
        });
        turnData.filesChanged = diff.trim().split('\n').length - 1;
      } catch {
        turnData.filesChanged = 0;
      }
    }

    writeJSON(turnFile, turnData);
  }

  // Git commit the turn
  if (isGitRepo(projectDir)) {
    const commitMsg = `[orchestra:${state.currentAgent}:turn-${state.currentTurn}] ${reportSummary || 'End of turn'}`;
    gitCommit(projectDir, commitMsg);
  }

  // Clean agent instruction file (remove orchestra section)
  if (agent) {
    const instructionPath = path.join(projectDir, agent.instructionFile);
    if (fs.existsSync(instructionPath)) {
      let content = fs.readFileSync(instructionPath, 'utf8');
      const marker = '# === ORCHESTRA AI BRIEFING ===';
      const idx = content.indexOf(marker);
      if (idx !== -1) {
        content = content.substring(0, idx).trimEnd() + '\n';
        fs.writeFileSync(instructionPath, content);
      }
    }
  }

  // Update state
  state.isActive = false;
  state.lastActivity = new Date().toISOString();
  setState(projectDir, state);

  const agentName = agent ? agent.name : state.currentAgent;
  console.log(`\x1b[32m✓  Turn #${state.currentTurn} by ${agentName} — completed.\x1b[0m`);
  if (isGitRepo(projectDir)) {
    console.log(`   Changes committed with tag: [orchestra:${state.currentAgent}:turn-${state.currentTurn}]`);
  }
  console.log(`\n   Next: run \x1b[36morchestra switch <agent>\x1b[0m to bring in the next agent.`);
  return true;
}

// ── STATUS ──────────────────────────────────────────────────

export function status(projectDir) {
  const config = getConfig(projectDir);
  if (!config) {
    console.log('\x1b[31m✗  No Orchestra project found. Run "orchestra init" first.\x1b[0m');
    return;
  }

  const state = getState(projectDir);
  const agents = {};

  // Load project-level agent profiles
  const agentsDir = orchestraPath(projectDir, 'agents');
  if (fs.existsSync(agentsDir)) {
    const files = fs.readdirSync(agentsDir).filter(f => f.endsWith('.json'));
    for (const f of files) {
      const a = readJSON(path.join(agentsDir, f));
      agents[a.id] = a;
    }
  }

  console.log('');
  console.log(`\x1b[35m  🎵 Orchestra AI — Project Status\x1b[0m`);
  console.log(`\x1b[35m  ═══════════════════════════════════\x1b[0m`);
  console.log(`  Project:      \x1b[1m${config.projectName}\x1b[0m`);
  console.log(`  Initialized:  ${new Date(config.createdAt).toLocaleDateString()}`);
  console.log(`  Total Turns:  ${state.totalTurns}`);
  console.log(`  Current Turn: ${state.isActive ? `#${state.currentTurn} (active)` : 'None'}`);
  console.log(`  Active Agent: ${state.isActive ? `\x1b[36m${state.currentAgent}\x1b[0m` : '\x1b[2mnone\x1b[0m'}`);
  console.log('');
  console.log(`  \x1b[1mAgents:\x1b[0m`);

  for (const a of Object.values(agents)) {
    const isActive = state.isActive && state.currentAgent === a.id;
    const dot = isActive ? '\x1b[32m●\x1b[0m' : '\x1b[2m○\x1b[0m';
    const statusText = isActive ? '\x1b[32m ACTIVE\x1b[0m' : `\x1b[2m ${a.turnsPlayed} turns\x1b[0m`;
    console.log(`    ${dot}  ${a.name.padEnd(16)}${statusText}`);
  }

  // Recent turns
  const turnsDir = orchestraPath(projectDir, 'turns');
  if (fs.existsSync(turnsDir)) {
    const turnFiles = fs.readdirSync(turnsDir).filter(f => f.endsWith('.json')).sort().slice(-5);
    if (turnFiles.length > 0) {
      console.log('');
      console.log(`  \x1b[1mRecent Turns:\x1b[0m`);
      for (const tf of turnFiles) {
        const turn = readJSON(path.join(turnsDir, tf));
        const icon = turn.status === 'active' ? '🟢' : '✅';
        const dur = turn.endedAt
          ? `${Math.round((new Date(turn.endedAt) - new Date(turn.startedAt)) / 60000)}m`
          : 'ongoing';
        console.log(`    ${icon}  Turn #${turn.turn}  ${turn.agentName.padEnd(14)} ${dur.padEnd(8)} ${turn.report || ''}`);
      }
    }
  }

  console.log('');
}

// ── LOG ─────────────────────────────────────────────────────

export function log(projectDir) {
  const config = getConfig(projectDir);
  if (!config) {
    console.log('\x1b[31m✗  No Orchestra project found.\x1b[0m');
    return;
  }

  const turnsDir = orchestraPath(projectDir, 'turns');
  if (!fs.existsSync(turnsDir)) {
    console.log('No turns recorded yet.');
    return;
  }

  const turnFiles = fs.readdirSync(turnsDir).filter(f => f.endsWith('.json')).sort();
  if (turnFiles.length === 0) {
    console.log('No turns recorded yet.');
    return;
  }

  console.log('');
  console.log(`\x1b[35m  🎵 Orchestra AI — Turn Log\x1b[0m`);
  console.log(`\x1b[35m  ═══════════════════════════\x1b[0m`);
  console.log(`  Project: ${config.projectName}`);
  console.log('');

  for (const tf of turnFiles) {
    const turn = readJSON(path.join(turnsDir, tf));
    const icon = turn.status === 'active' ? '🟢' : '✅';
    const started = new Date(turn.startedAt).toLocaleString();
    const ended = turn.endedAt ? new Date(turn.endedAt).toLocaleString() : 'ongoing';

    console.log(`  ${icon} \x1b[1mTurn #${turn.turn}\x1b[0m — \x1b[36m${turn.agentName}\x1b[0m`);
    console.log(`     Started:  ${started}`);
    console.log(`     Ended:    ${ended}`);
    if (turn.report) {
      console.log(`     Summary:  ${turn.report}`);
    }
    if (turn.filesChanged !== undefined) {
      console.log(`     Files:    ${turn.filesChanged} changed`);
    }
    console.log('');
  }
}

// ── DASHBOARD ───────────────────────────────────────────────

export function dashboard(projectDir, port = 4321) {
  const config = getConfig(projectDir);
  if (!config) {
    console.log('\x1b[31m✗  No Orchestra project found. Run "orchestra init" first.\x1b[0m');
    return;
  }

  const dashboardPath = path.join(__dirname, '..', '..', 'dashboard', 'index.html');
  if (!fs.existsSync(dashboardPath)) {
    console.log('\x1b[31m✗  Dashboard file not found.\x1b[0m');
    return;
  }

  // Gather all data for the dashboard
  const state = getState(projectDir);
  const agents = [];
  const agentsDir = orchestraPath(projectDir, 'agents');
  if (fs.existsSync(agentsDir)) {
    for (const f of fs.readdirSync(agentsDir).filter(f => f.endsWith('.json'))) {
      agents.push(readJSON(path.join(agentsDir, f)));
    }
  }

  const turns = [];
  const turnsDir = orchestraPath(projectDir, 'turns');
  if (fs.existsSync(turnsDir)) {
    for (const f of fs.readdirSync(turnsDir).filter(f => f.endsWith('.json')).sort()) {
      turns.push(readJSON(path.join(turnsDir, f)));
    }
  }

  const reports = {};
  const reportsDir = orchestraPath(projectDir, 'reports');
  if (fs.existsSync(reportsDir)) {
    for (const f of fs.readdirSync(reportsDir).filter(f => f.endsWith('.md'))) {
      reports[f] = fs.readFileSync(path.join(reportsDir, f), 'utf8');
    }
  }

  const dashboardData = { config, state, agents, turns, reports };

  // Read dashboard HTML and inject data
  let html = fs.readFileSync(dashboardPath, 'utf8');
  html = html.replace(
    '/*__ORCHESTRA_DATA__*/',
    `window.__ORCHESTRA__ = ${JSON.stringify(dashboardData)};`
  );

  // Simple HTTP server (zero dependencies)
  const server = http.createServer((req, res) => {
    // API endpoint to refresh data
    if (req.url === '/api/data') {
      // Re-read all data
      const freshState = getState(projectDir);
      const freshAgents = [];
      if (fs.existsSync(agentsDir)) {
        for (const f of fs.readdirSync(agentsDir).filter(f => f.endsWith('.json'))) {
          freshAgents.push(readJSON(path.join(agentsDir, f)));
        }
      }
      const freshTurns = [];
      if (fs.existsSync(turnsDir)) {
        for (const f of fs.readdirSync(turnsDir).filter(f => f.endsWith('.json')).sort()) {
          freshTurns.push(readJSON(path.join(turnsDir, f)));
        }
      }
      const freshReports = {};
      if (fs.existsSync(reportsDir)) {
        for (const f of fs.readdirSync(reportsDir).filter(f => f.endsWith('.md'))) {
          freshReports[f] = fs.readFileSync(path.join(reportsDir, f), 'utf8');
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ config: getConfig(projectDir), state: freshState, agents: freshAgents, turns: freshTurns, reports: freshReports }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
  });

  server.listen(port, () => {
    console.log('');
    console.log(`\x1b[35m  🎵 Orchestra AI Dashboard\x1b[0m`);
    console.log(`\x1b[35m  ════════════════════════════\x1b[0m`);
    console.log(`  Running at: \x1b[36mhttp://localhost:${port}\x1b[0m`);
    console.log(`  Press Ctrl+C to stop.`);
    console.log('');

    // Try to open in browser
    try {
      const openCmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
      execSync(`${openCmd} http://localhost:${port}`, { stdio: 'pipe' });
    } catch { /* ignore */ }
  });
}
