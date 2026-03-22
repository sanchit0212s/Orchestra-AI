import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import pty from 'node-pty';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = process.env.PORT || 4321;
const AGENTS_DIR = path.join(__dirname, 'src', 'agents');
const PUBLIC_DIR = path.join(__dirname, 'public');

// ── State ───────────────────────────────────────────────
let currentProject = null;   // { name, directory, createdAt }
let currentAgent = null;     // agent config object
let currentPty = null;       // node-pty instance
let currentTurn = 0;
let terminalWs = null;       // WebSocket connection for terminal

// ── Agent Registry ──────────────────────────────────────
function loadAgents() {
  const agents = [];
  const files = fs.readdirSync(AGENTS_DIR).filter(f => f.endsWith('.json'));
  for (const file of files) {
    agents.push(JSON.parse(fs.readFileSync(path.join(AGENTS_DIR, file), 'utf8')));
  }
  return agents;
}

function findAgent(query) {
  const agents = loadAgents();
  const q = query.toLowerCase();
  return agents.find(a =>
    a.id.toLowerCase() === q ||
    a.name.toLowerCase() === q ||
    a.shortName.toLowerCase() === q ||
    a.command.toLowerCase() === q
  ) || agents.find(a =>
    a.id.toLowerCase().includes(q) ||
    a.name.toLowerCase().includes(q)
  );
}

// ── Project Management ──────────────────────────────────
function getProjectsFile() {
  const dir = path.join(__dirname, '.orchestra-global');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'projects.json');
  if (!fs.existsSync(file)) fs.writeFileSync(file, '[]');
  return file;
}

function loadProjects() {
  return JSON.parse(fs.readFileSync(getProjectsFile(), 'utf8'));
}

function saveProjects(projects) {
  fs.writeFileSync(getProjectsFile(), JSON.stringify(projects, null, 2));
}

function createProject(name, directory, brief) {
  // Create project directory if needed
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory, { recursive: true });
  }

  const orchDir = path.join(directory, '.orchestra');
  fs.mkdirSync(orchDir, { recursive: true });
  fs.mkdirSync(path.join(orchDir, 'diaries'), { recursive: true });
  fs.mkdirSync(path.join(orchDir, 'backups'), { recursive: true });

  // Write project brief
  const briefContent = `# Project Brief — ${name}\n\n${brief}\n`;
  fs.writeFileSync(path.join(orchDir, 'PROJECT_BRIEF.md'), briefContent);
  // Master backup (never touched after creation)
  fs.writeFileSync(path.join(orchDir, 'backups', 'PROJECT_BRIEF_MASTER.md'), briefContent);

  // Initialize register
  const registerHeader = `# Project Register — ${name}\n\nThis is the shared register for all agents. Each agent APPENDS their entry below. NEVER delete existing entries.\n\n---\n`;
  fs.writeFileSync(path.join(orchDir, 'REGISTER.md'), registerHeader);

  // Initialize empty diaries
  const agents = loadAgents();
  for (const agent of agents) {
    const diaryPath = path.join(orchDir, 'diaries', `${agent.name.replace(/\s+/g, '')}_DIARY.md`);
    fs.writeFileSync(diaryPath, `# ${agent.name} — Personal Diary for "${name}"\n\nThis is ${agent.name}'s personal diary. Append detailed notes, analysis, and findings here.\n\n---\n`);
  }

  // State file
  const state = {
    projectName: name,
    directory,
    createdAt: new Date().toISOString(),
    currentAgent: null,
    currentTurn: 0,
    totalTurns: 0,
    isActive: false,
    turns: [],
  };
  fs.writeFileSync(path.join(orchDir, 'state.json'), JSON.stringify(state, null, 2));

  // Save to global projects list
  const projects = loadProjects();
  const project = { name, directory, createdAt: state.createdAt, id: Date.now().toString() };
  projects.push(project);
  saveProjects(projects);

  return project;
}

// ── SOP & Briefing ──────────────────────────────────────
function generateInstructionFile(projectDir, agent) {
  const orchDir = path.join(projectDir, '.orchestra');
  const state = JSON.parse(fs.readFileSync(path.join(orchDir, 'state.json'), 'utf8'));
  const brief = fs.readFileSync(path.join(orchDir, 'PROJECT_BRIEF.md'), 'utf8');
  const register = fs.readFileSync(path.join(orchDir, 'REGISTER.md'), 'utf8');

  const diaryName = `${agent.name.replace(/\s+/g, '')}_DIARY.md`;
  const diaryPath = path.join(orchDir, 'diaries', diaryName);
  const diary = fs.existsSync(diaryPath) ? fs.readFileSync(diaryPath, 'utf8') : '';

  const sop = `# === ORCHESTRA AI — STANDARD OPERATING PROCEDURES ===

You are **${agent.name}**, an employee in the Orchestra AI workspace.
You are working on the project described below. Other AI agents also work on this project in turns.

## YOUR MANDATORY STARTUP CHECKLIST:
1. Read the PROJECT BRIEF below to understand the project
2. Read the REGISTER below to see what other agents have done
3. Read YOUR DIARY below to recall your own previous work
4. Then begin working on whatever the boss (user) asks you to do

## RULES YOU MUST FOLLOW:
- When asked to update the register or diary, ALWAYS APPEND at the end. NEVER delete or overwrite existing entries.
- When updating REGISTER.md, use this format:
  ---
  ### Turn #${state.totalTurns + 1} | ${agent.name} | [current date/time]
  **Requested by boss:** [what the user asked you to do]
  **What I did:** [bullet points of actions taken]
  **Current status analysis:**
  - WORKING: [what is functional]
  - NOT WORKING: [what is broken/incomplete]
  - RISKY: [potential issues or concerns]
  - GOOD: [positive observations]
  **Files modified:** [list of files changed]
  ---

- When updating your diary, be detailed: include your analysis, reasoning, concerns, and recommendations.
- The register is at: .orchestra/REGISTER.md
- Your diary is at: .orchestra/diaries/${diaryName}
- The project brief is at: .orchestra/PROJECT_BRIEF.md (you may suggest updates to the boss)
- If the boss approves changes to the project brief, update it but ONLY APPEND or MODIFY — never delete the core description.

---

## PROJECT BRIEF:
${brief}

---

## PROJECT REGISTER (shared log of all agents):
${register}

---

## YOUR PERSONAL DIARY:
${diary}

---

## BEGIN WORK
Read the above carefully, then wait for the boss to give you instructions. If this is your first time on this project, briefly acknowledge that you've read the project brief and register, and ask the boss what they'd like you to work on.
`;

  // Write to the agent's native instruction file
  const instructionPath = path.join(projectDir, agent.instructionFile);

  // Preserve any existing non-orchestra content
  let existing = '';
  if (fs.existsSync(instructionPath)) {
    existing = fs.readFileSync(instructionPath, 'utf8');
    const marker = '# === ORCHESTRA AI';
    const idx = existing.indexOf(marker);
    if (idx !== -1) {
      existing = existing.substring(0, idx).trimEnd();
    }
  }

  fs.writeFileSync(instructionPath, existing + (existing ? '\n\n' : '') + sop);
  return true;
}

function cleanInstructionFile(projectDir, agent) {
  const instructionPath = path.join(projectDir, agent.instructionFile);
  if (!fs.existsSync(instructionPath)) return;

  let content = fs.readFileSync(instructionPath, 'utf8');
  const marker = '# === ORCHESTRA AI';
  const idx = content.indexOf(marker);
  if (idx !== -1) {
    content = content.substring(0, idx).trimEnd();
    if (content) {
      fs.writeFileSync(instructionPath, content + '\n');
    } else {
      fs.unlinkSync(instructionPath);
    }
  }
}

// ── PTY Management ──────────────────────────────────────
function launchAgent(projectDir, agent) {
  if (currentPty) {
    currentPty.kill();
    currentPty = null;
  }

  // Write instruction file before launching
  generateInstructionFile(projectDir, agent);

  // Update state
  const statePath = path.join(projectDir, '.orchestra', 'state.json');
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  state.totalTurns++;
  state.currentTurn = state.totalTurns;
  state.currentAgent = agent.id;
  state.isActive = true;
  state.turns.push({
    turn: state.totalTurns,
    agent: agent.id,
    agentName: agent.name,
    startedAt: new Date().toISOString(),
    endedAt: null,
    status: 'active',
  });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

  currentAgent = agent;
  currentTurn = state.totalTurns;
  currentProject = { name: state.projectName, directory: projectDir };

  // Spawn the agent in a PTY
  const shell = agent.command;
  currentPty = pty.spawn(shell, [], {
    name: 'xterm-256color',
    cols: 120,
    rows: 30,
    cwd: projectDir,
    env: { ...process.env, TERM: 'xterm-256color' },
  });

  // Forward PTY output to WebSocket
  currentPty.onData((data) => {
    if (terminalWs && terminalWs.readyState === 1) {
      terminalWs.send(JSON.stringify({ type: 'output', data }));
    }
  });

  currentPty.onExit(({ exitCode }) => {
    if (terminalWs && terminalWs.readyState === 1) {
      terminalWs.send(JSON.stringify({
        type: 'agent-exited',
        agent: agent.name,
        exitCode,
        turn: currentTurn,
      }));
    }

    // Update state
    if (fs.existsSync(statePath)) {
      const s = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      s.isActive = false;
      const lastTurn = s.turns[s.turns.length - 1];
      if (lastTurn) {
        lastTurn.endedAt = new Date().toISOString();
        lastTurn.status = 'completed';
      }
      fs.writeFileSync(statePath, JSON.stringify(s, null, 2));
    }

    cleanInstructionFile(projectDir, agent);
    currentPty = null;
    currentAgent = null;
  });

  return { turn: state.totalTurns, agent: agent.name };
}

function sendToTerminal(data) {
  if (currentPty) {
    currentPty.write(data);
  }
}

function resizeTerminal(cols, rows) {
  if (currentPty) {
    currentPty.resize(cols, rows);
  }
}

// ── Save Command ────────────────────────────────────────
function sendSaveCommand() {
  if (!currentPty || !currentAgent || !currentProject) return false;

  const agentDiaryName = `${currentAgent.name.replace(/\s+/g, '')}_DIARY.md`;
  const savePrompt = `\nPlease do the following RIGHT NOW — this is important:\n\n1. APPEND a new entry to .orchestra/REGISTER.md (do NOT delete existing content, only add at the end). Include:\n   - Turn number, your name, current date/time\n   - What the boss requested\n   - What you did (bullet points)\n   - Current status analysis: what's WORKING, what's NOT WORKING, what's RISKY, what's GOOD\n   - Files you modified\n\n2. APPEND a new entry to .orchestra/diaries/${agentDiaryName} (do NOT delete existing content). Include your detailed analysis, reasoning, concerns, and recommendations.\n\nDo this now before anything else.\n`;

  currentPty.write(savePrompt);
  return true;
}

// ── HTTP Server ─────────────────────────────────────────
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // ── API Routes ──
  if (url.pathname === '/api/agents') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(loadAgents()));
    return;
  }

  if (url.pathname === '/api/projects' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(loadProjects()));
    return;
  }

  if (url.pathname === '/api/projects' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { name, directory, brief } = JSON.parse(body);
        if (!name || !directory || !brief) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'name, directory, and brief are required' }));
          return;
        }
        const project = createProject(name, directory, brief);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(project));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  if (url.pathname === '/api/launch' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { agentId, projectDir } = JSON.parse(body);
        const agent = findAgent(agentId);
        if (!agent) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Agent not found' }));
          return;
        }
        if (!fs.existsSync(path.join(projectDir, '.orchestra'))) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Not an Orchestra project' }));
          return;
        }
        const result = launchAgent(projectDir, agent);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  if (url.pathname === '/api/save' && req.method === 'POST') {
    const result = sendSaveCommand();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: result }));
    return;
  }

  if (url.pathname === '/api/switch' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { agentId, projectDir } = JSON.parse(body);
        const agent = findAgent(agentId);
        if (!agent) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Agent not found' }));
          return;
        }

        // Kill current PTY if running
        if (currentPty) {
          const prevAgent = currentAgent;
          if (prevAgent) cleanInstructionFile(projectDir, prevAgent);
          currentPty.kill();
          currentPty = null;
        }

        // Launch new agent
        const result = launchAgent(projectDir, agent);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  if (url.pathname === '/api/state' && req.method === 'GET') {
    const dir = url.searchParams.get('dir');
    if (dir && fs.existsSync(path.join(dir, '.orchestra', 'state.json'))) {
      const state = JSON.parse(fs.readFileSync(path.join(dir, '.orchestra', 'state.json'), 'utf8'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(state));
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(null));
    }
    return;
  }

  if (url.pathname === '/api/files' && req.method === 'GET') {
    const dir = url.searchParams.get('dir');
    const file = url.searchParams.get('file');
    if (dir && file) {
      const filePath = path.join(dir, '.orchestra', file);
      if (fs.existsSync(filePath)) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(fs.readFileSync(filePath, 'utf8'));
      } else {
        res.writeHead(404);
        res.end('File not found');
      }
    } else {
      res.writeHead(400);
      res.end('dir and file params required');
    }
    return;
  }

  if (url.pathname === '/api/stop' && req.method === 'POST') {
    if (currentPty) {
      if (currentAgent && currentProject) {
        cleanInstructionFile(currentProject.directory, currentAgent);
      }
      currentPty.kill();
      currentPty = null;
      currentAgent = null;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true }));
    return;
  }

  // ── Static Files ──
  let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
  const fullPath = path.join(PUBLIC_DIR, filePath);

  if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
    const ext = path.extname(fullPath);
    const mimeTypes = {
      '.html': 'text/html',
      '.js': 'application/javascript',
      '.css': 'text/css',
      '.json': 'application/json',
      '.png': 'image/png',
      '.svg': 'image/svg+xml',
    };
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
    res.end(fs.readFileSync(fullPath));
  } else {
    // Serve index.html for SPA routing
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')));
  }
});

// ── WebSocket Server ────────────────────────────────────
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  terminalWs = ws;

  ws.on('message', (msg) => {
    try {
      const parsed = JSON.parse(msg);

      if (parsed.type === 'input') {
        sendToTerminal(parsed.data);
      }

      if (parsed.type === 'resize') {
        resizeTerminal(parsed.cols, parsed.rows);
      }
    } catch {
      // Raw text input fallback
      sendToTerminal(msg.toString());
    }
  });

  ws.on('close', () => {
    if (terminalWs === ws) {
      terminalWs = null;
    }
  });

  // Send current state
  ws.send(JSON.stringify({
    type: 'init',
    hasActiveAgent: !!currentPty,
    agent: currentAgent?.name || null,
    project: currentProject?.name || null,
    turn: currentTurn,
  }));
});

// ── Start ───────────────────────────────────────────────
server.listen(PORT, () => {
  console.log('');
  console.log('\x1b[35m  🎵 Orchestra AI\x1b[0m');
  console.log('\x1b[35m  ════════════════\x1b[0m');
  console.log(`  Running at: \x1b[36mhttp://localhost:${PORT}\x1b[0m`);
  console.log('  Press Ctrl+C to stop.');
  console.log('');
});
