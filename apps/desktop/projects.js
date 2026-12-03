// projects.js — Projects: a piece of work with a folder on disk.
//
// A project owns a root folder under the projects root (default ~/Switchboard),
// attaches zero or more folders (the cwds sessions run in), and files sessions
// under itself or under one of its tracks. The folder on disk carries the
// context: CLAUDE.md / AGENTS.md is the brief every session below it reads,
// plan.md holds the plan in whatever form the agent writes it, plan-tracker.md
// is the fixed-format checklist Switchboard reads for progress, and todos.md
// the follow-ups.
//
// Rows live in their own tables (db.js: projects, project_folders, tracks) and
// the session ↔ project link is session_meta.projectId / trackId. Nothing here
// is keyed on the `project:<path>` settings blob, which is deleted when a folder
// is hidden.
//
// Like session-cache.js this is a singleton initialised with init(ctx) so tests
// can hand it a fake db and a fake session list.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const git = require('./git');
const gitActions = require('./git-actions');
const commitMessage = require('./commit-message');
const projectIcons = require('./project-icons');
const { uniqueNames } = require('./public/new-project-model');
const { ENV_FILE_NAME, ENV_FILE_TEMPLATE } = require('./public/env-files-model');
const gitGraphService = require('./git-graph-service');
const pullRequests = require('./pull-requests');
const pullRequestDetail = require('./pull-request-detail');
const pullRequestFileDiff = require('./pull-request-file-diff');
const pullRequestSearch = require('./pull-request-search');
const pullRequestEdits = require('./pull-request-edits');
const actions = require('./actions');
const actionsEdits = require('./actions-edits');
const planParser = require('./public/plan-parser');
const sessionConfig = require('./public/session-config');

const DEFAULT_ROOT_NAME = 'Switchboard';
const REPOS_DIR = 'repos';
const ADDED_FILES_DIR = 'added-files';
const BRANCH_NAME_RE = /^(?!-)[A-Za-z0-9._\/-]+$/;
const SLUG_MAX = 60;
const FOLDER_MODES = new Set(['in-place', 'worktree']);
const PROJECT_STATUSES = new Set(['active', 'done']);
// A .env is a few lines; anything larger under that name is something else.
const ENV_FILE_MAX_BYTES = 1024 * 1024;
const ENV_SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', '.venv', 'venv']);

const scheduleTime = require('./public/schedule-time');

let db, log, buildProjectsFromCache, notifyRendererProjectsChanged, isHarnessId, plansDir;

function init(ctx) {
  db = ctx.db;
  log = ctx.log || console;
  buildProjectsFromCache = ctx.buildProjectsFromCache;
  notifyRendererProjectsChanged = ctx.notifyRendererProjectsChanged || (() => {});
  // Which CLI ids a track may name. Main passes the harness registry; tests
  // and callers that do not care accept anything.
  isHarnessId = ctx.isHarnessId || (() => true);
  // Where Claude Code keeps plan-mode plans (~/.claude/plans), for adopting one.
  plansDir = ctx.plansDir || path.join(os.homedir(), '.claude', 'plans');
  // Project templates; tests point this at a temp folder or the bundled one.
  templatesDir = ctx.templatesDir || null;
  // The projects' pictures (project-icons.js); tests point this at a temp folder.
  iconsDir = ctx.iconsDir || null;
}

// --- Root and slugs ---

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~' + path.sep) || p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** Where new projects are created. A global-only setting, like hiddenProjects. */
function projectsRoot() {
  const global = (db.getSetting && db.getSetting('global')) || {};
  const configured = typeof global.projectsRoot === 'string' ? global.projectsRoot.trim() : '';
  return configured ? path.resolve(expandHome(configured)) : path.join(os.homedir(), DEFAULT_ROOT_NAME);
}

/** Lowercase, runs of non [a-z0-9] become "-", trimmed, at most SLUG_MAX chars. */
function slugify(name) {
  let slug = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length > SLUG_MAX) slug = slug.slice(0, SLUG_MAX).replace(/-+$/g, '');
  return slug;
}

/** slugify(name), with -2, -3, … appended while a project already uses it. */
function uniqueSlug(name) {
  const base = slugify(name) || 'project';
  if (!db.getProjectBySlug(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!db.getProjectBySlug(candidate)) return candidate;
  }
}

// --- Files written into a new project folder ---
//
// The brief uses absolute paths throughout, because a session may start in an
// attached folder rather than the project folder and "./plan.md" would then
// point at the wrong place.
//
// Everything Switchboard owns — the title, the project folder, the working
// rules and the attached-folder list — sits in one block between markers. It
// is rewritten whole on every sync, so a change to any of it reaches projects
// that already exist. Anything outside the markers is the user's and is never
// touched.

const MANAGED_START = '<!-- switchboard:managed -->';
const MANAGED_END = '<!-- /switchboard:managed -->';
const MANAGED_NOTE = '<!-- Managed by Switchboard: this block is replaced on update. Put your own notes outside it. -->';
const BRIEF_FILES = ['CLAUDE.md', 'AGENTS.md'];

function foldersSection(folderPaths) {
  const lines = ['## Attached folders'];
  if (!folderPaths.length) {
    lines.push('No folders are attached yet. Attach the repos this project works in from the project settings in Switchboard.');
  } else {
    lines.push("These attached folders are part of the project's working context. Unless the user specifies otherwise, interpret their requests—including questions, explanations, investigations, reviews, planning, and changes—in the context of these folders. Inspect the relevant attached folders to understand the request and ground your response in their contents. The project folder holds shared plans, notes, drafts, and context; it is not the full scope of the work. The first time you work in an attached folder in a session, read its own instructions (CLAUDE.md or AGENTS.md at its root) and follow them there. Once read, they hold for the rest of the session; do not re-read them before each task.");
    for (const p of folderPaths) lines.push(`- ${p}`);
  }
  return lines.join('\n') + '\n';
}

// The plan itself is the agent's to shape (plan.md). What Switchboard reads is
// the tracker (plan-tracker.md), whose format is fixed so progress can be
// parsed. Neither is read at the start of a session; the rules say to open
// them only when the user brings the plan or the todos up. None of these
// files is created up front: the agent makes them when it first needs them.
// note.md is the user's own notes pad (the Note button), made when first opened.
const PROJECT_FILES = ['plan.md', 'plan-tracker.md', 'todos.md', 'memory.md', 'note.md'];

/**
 * The one block Switchboard owns: title, folder, rules, attached folders, and
 * the sections other modules add for the project (`extra`, e.g. the code graph
 * of knowledge.js).
 */
function managedBlock(name, root, folderPaths = [], extra = '') {
  return `${MANAGED_START}
${MANAGED_NOTE}
# ${name}
Project folder: ${root}

${briefRules(root)}
${foldersSection(folderPaths)}${extra ? `\n${extra.endsWith('\n') ? extra : `${extra}\n`}` : ''}${MANAGED_END}
`;
}

// Sections other modules add to a project's managed block: fn(projectId) → Markdown or ''.
const briefSections = [];

function addBriefSection(fn) {
  if (typeof fn === 'function') briefSections.push(fn);
}

function extraBriefSections(projectId) {
  const parts = [];
  for (const fn of briefSections) {
    try {
      const text = fn(projectId);
      if (typeof text === 'string' && text.trim()) parts.push(text.trimEnd());
    } catch (err) {
      log.error?.('[projects] a brief section failed', err);
    }
  }
  return parts.join('\n\n');
}

// Modules told when a folder joins a project or leaves it (knowledge.js
// indexes a folder that joins a project with the code graph on, and gives a
// worktree a graph of its own while it is there):
// fn({ projectId, folder: { path, mode, sourcePath, branch }, change: 'attached' | 'detached' }).
// A folder that moves leaves from its old path and joins at the new one.
const folderListeners = [];

function onFolderChange(fn) {
  if (typeof fn === 'function') folderListeners.push(fn);
}

// Modules told when a project is made, before its folders join it (knowledge.js
// turns the code graph on): fn({ projectId }).
const createdListeners = [];

function onProjectCreated(fn) {
  if (typeof fn === 'function') createdListeners.push(fn);
}

// Modules told when a project is deleted, after its folders were reported
// detached (knowledge.js deletes its project folder's graph): fn({ projectId, root }).
const deletedListeners = [];

function onProjectDeleted(fn) {
  if (typeof fn === 'function') deletedListeners.push(fn);
}

function projectDeleted(projectId, root) {
  for (const fn of deletedListeners) {
    try { fn({ projectId, root }); } catch (err) { log.error?.('[projects] a project listener failed', err); }
  }
}

function projectCreated(projectId) {
  for (const fn of createdListeners) {
    try { fn({ projectId }); } catch (err) { log.error?.('[projects] a project listener failed', err); }
  }
}

function folderChanged(projectId, folder, change) {
  if (!folder) return;
  const event = {
    projectId,
    folder: { path: folder.path, mode: folder.mode || 'in-place', sourcePath: folder.sourcePath || null, branch: folder.branch || null },
    change,
  };
  for (const fn of folderListeners) {
    try { fn(event); } catch (err) { log.error?.('[projects] a folder listener failed', err); }
  }
}

/**
 * A new brief: the managed block, then whatever the template adds below it as
 * the user's own text. Without a template the managed block is the whole file.
 */
function defaultBrief(name, root, folderPaths = [], header = null) {
  const block = managedBlock(name, root, folderPaths);
  return header ? `${block}\n${header}` : block;
}

function briefRules(root) {
  const plan = path.join(root, 'plan.md');
  const tracker = path.join(root, 'plan-tracker.md');
  const todos = path.join(root, 'todos.md');
  const memory = path.join(root, 'memory.md');
  const note = path.join(root, NOTE_FILE);
  return `## Working rules
- This folder is the project. Keep plans, notes and drafts here, not in the attached folders.
- When the user asks for a plan, write it to ${plan} in whatever form fits the work.
- Whenever you write or change a plan, also keep ${tracker} up to date: one
  "## Phase N: title" heading per phase, each with "- [ ]" checkbox items under it.
  Tick an item when it is finished and the heading's own checkbox when the whole
  phase is done. Switchboard reads this file to show progress.
- Keep follow-ups and ideas in ${todos} as "- [ ]" checkbox lines. When asked to
  add a todo, append it there. Tick a todo when it is done. Work that is already
  a phase or an item in the tracker does not belong in the todos as well.
- Anything you want to remember across sessions goes in ${memory}.
- ${note} is the user's own notes pad. Do not write in it unless the user asks
  you to.
- Read ${plan}, ${tracker} or ${todos} only when the user brings up the plan or
  the todos. Not at the start of a session, and not again before each task.
  What you have already read stays current until you change it.
- These files may not exist yet. Create them when you first need them.
`;
}

function writeIfMissing(filePath, content) {
  if (fs.existsSync(filePath)) return false;
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
}

/**
 * Only the brief and the environment file are written up front; plan,
 * tracker, todos and memory are the agent's to create. A template's own
 * local.env.sh is kept.
 */
function writeProjectFiles(root, name, folderPaths, header = null) {
  const brief = defaultBrief(name, root, folderPaths, header);
  for (const file of BRIEF_FILES) writeIfMissing(path.join(root, file), brief);
  writeIfMissing(path.join(root, ENV_FILE_NAME), ENV_FILE_TEMPLATE);
}

// --- Templates ---
//
// A template is a folder under <data dir>/templates/<kind>/ with a
// template.json ({ name, description, tracks }) and the files a new project
// starts with. Three are seeded from the app's own templates/ folder the
// first time the folder is missing; after that they are the user's to edit,
// and a new folder there is a new template with no code change. A template's
// CLAUDE.md is the top of the brief; the working rules and the folder block
// are still appended, so every project keeps the same contract.

const BUNDLED_TEMPLATES_DIR = path.join(__dirname, 'templates');
const TEMPLATE_META = 'template.json';
const TEMPLATE_KIND_RE = /^[a-z0-9][a-z0-9-]*$/;
let templatesDir = null;
let iconsDir = null;

function dataDir() {
  return process.env.SWITCHBOARD_DATA_DIR ? path.resolve(process.env.SWITCHBOARD_DATA_DIR) : path.join(os.homedir(), '.switchboard');
}

function projectIconsDir() {
  return iconsDir || path.join(dataDir(), 'project-icons');
}

function templatesRoot() {
  return templatesDir || path.join(dataDir(), 'templates');
}

/** Copy the bundled templates in when the folder does not exist yet. Never overwrites. */
function seedTemplates() {
  const dir = templatesRoot();
  if (fs.existsSync(dir)) return false;
  if (!fs.existsSync(BUNDLED_TEMPLATES_DIR)) return false;
  try {
    fs.cpSync(BUNDLED_TEMPLATES_DIR, dir, { recursive: true });
    return true;
  } catch (err) {
    log.error?.(`[projects] could not seed templates into ${dir}`, err);
    return false;
  }
}

function readTemplate(kind) {
  if (typeof kind !== 'string' || !TEMPLATE_KIND_RE.test(kind)) return null;
  const dir = path.join(templatesRoot(), kind);
  const metaPath = path.join(dir, TEMPLATE_META);
  if (!fs.existsSync(metaPath)) return null;
  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { return null; }
  const tracks = (Array.isArray(meta.tracks) ? meta.tracks : [])
    .map(t => (typeof t === 'string' ? { name: t } : t))
    .filter(t => t && typeof t.name === 'string' && t.name.trim())
    .map(t => ({ name: t.name.trim(), cli: typeof t.cli === 'string' && t.cli ? t.cli : null }));
  return { kind, dir, name: typeof meta.name === 'string' && meta.name.trim() ? meta.name.trim() : kind, description: typeof meta.description === 'string' ? meta.description : '', tracks };
}

function listTemplates() {
  seedTemplates();
  const dir = templatesRoot();
  const templates = [];
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const template = readTemplate(entry.name);
      if (template) templates.push({ kind: template.kind, name: template.name, description: template.description, tracks: template.tracks });
    }
  }
  templates.sort((a, b) => a.name.localeCompare(b.name));
  return { dir, templates };
}

function renderTemplateText(text, vars) {
  return String(text).replace(/\{\{\s*(name|slug|root)\s*\}\}/g, (_m, key) => vars[key] ?? '');
}

/**
 * Copy a template's files into a new project folder. Markdown files have
 * {{name}}, {{slug}} and {{root}} filled in; template.json and the brief
 * files are skipped (the brief is composed separately). Returns the brief
 * header from the template's CLAUDE.md, or null.
 */
function applyTemplate(template, root, vars) {
  let header = null;
  const walk = (from, rel) => {
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      const source = path.join(from, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(path.join(root, childRel), { recursive: true });
        walk(source, childRel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!rel && entry.name === TEMPLATE_META) continue;
      if (!rel && BRIEF_FILES.includes(entry.name)) {
        if (entry.name === 'CLAUDE.md' || (entry.name === 'AGENTS.md' && !header)) {
          header = renderTemplateText(fs.readFileSync(source, 'utf8'), vars).trimEnd() + '\n';
        }
        continue;
      }
      const dest = path.join(root, childRel);
      if (fs.existsSync(dest)) continue;
      if (/\.md$/i.test(entry.name)) fs.writeFileSync(dest, renderTemplateText(fs.readFileSync(source, 'utf8'), vars), 'utf8');
      else fs.copyFileSync(source, dest);
    }
  };
  walk(template.dir, '');
  return header;
}

const NOTE_FILE = 'note.md';
// What older versions wrote in a new note: its title and nothing else.
const GENERATED_NOTE = /^# [^\n]* note\s*$/;

/** True when the note holds something of the user's: not empty, and not only the title it was once made with. */
function hasNote(root) {
  const text = readTextOrEmpty(path.join(root, NOTE_FILE));
  return !!text.trim() && !GENERATED_NOTE.test(text);
}

/** A note that still holds only the title it was made with is emptied: the pad is the user's. */
function emptyUntouchedNote(filePath) {
  try {
    if (GENERATED_NOTE.test(fs.readFileSync(filePath, 'utf8'))) fs.writeFileSync(filePath, '', 'utf8');
  } catch {}
}

/**
 * Create one of the agent-owned files when the user opens it from the page
 * before any session has. Only the known names, only when missing. The
 * agent's files start with their title; the note (note.md, there is one per
 * project) starts empty.
 */
function createProjectFile(projectId, name, content) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  if (!PROJECT_FILES.includes(name)) return { error: `Not a project file: ${name}` };
  const filePath = path.join(project.root, name);
  if (fs.existsSync(filePath)) {
    if (name === NOTE_FILE) emptyUntouchedNote(filePath);
    return { ok: true, filePath, created: false };
  }
  const label = name.replace(/\.md$/, '').replace(/-/g, ' ');
  const text = typeof content === 'string' ? content : (name === NOTE_FILE ? '' : `# ${project.name} ${label}\n\n`);
  try { fs.writeFileSync(filePath, text, 'utf8'); } catch (err) { return { error: err.message }; }
  return { ok: true, filePath, created: true };
}

/** Files the user has dropped into this project's durable context folder. */
function addedFilesAtRoot(root) {
  const dirPath = path.join(root, ADDED_FILES_DIR);
  let entries;
  try {
    if (!fs.lstatSync(dirPath).isDirectory()) return { dirPath, files: [] };
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch { entries = []; }
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const filePath = path.join(dirPath, entry.name);
    let stat;
    try { stat = fs.lstatSync(filePath); } catch { continue; }
    files.push({
      name: entry.name,
      relativePath: path.join(ADDED_FILES_DIR, entry.name),
      type: 'file',
      size: stat.size,
      modified: stat.mtime.toISOString(),
    });
  }
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return { dirPath, files };
}

// Bounds for the Overview's Recent Files walk, so a project folder that
// collects something huge cannot stall the page.
const RECENT_FILES_MAX_DEPTH = 6;
const RECENT_FILES_MAX_ENTRIES = 5000;

/**
 * The newest files in the project folder, by when each was created, so a plan
 * edited every hour does not crowd out a file added today. Skips the briefs
 * and the local.env.sh every project starts with, attached repositories under repos/, hidden
 * entries and dependency folders. Symlinks are not followed.
 */
function listRecentProjectFiles(projectId, limit = 5) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const count = Math.max(1, Math.min(50, Number(limit) || 5));
  const root = project.root;
  const found = [];
  let visited = 0;
  const walk = (rel, depth) => {
    let entries;
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (++visited > RECENT_FILES_MAX_ENTRIES) return;
      if (entry.name.startsWith('.')) continue;
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) {
        if ((!rel && entry.name === REPOS_DIR) || ENV_SKIP_DIRS.has(entry.name) || depth >= RECENT_FILES_MAX_DEPTH) continue;
        walk(childRel, depth + 1);
      } else if (entry.isFile() && !(!rel && (BRIEF_FILES.includes(entry.name) || entry.name === ENV_FILE_NAME))) {
        let stat;
        try { stat = fs.lstatSync(path.join(root, childRel)); } catch { continue; }
        // Filesystems that do not record creation time report 0; use mtime there.
        const addedMs = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
        found.push({ name: entry.name, relativePath: childRel, added: new Date(addedMs).toISOString(), size: stat.size, addedMs });
      }
    }
  };
  walk('', 0);
  found.sort((a, b) => b.addedMs - a.addedMs || a.relativePath.localeCompare(b.relativePath));
  return { ok: true, files: found.slice(0, count).map(({ addedMs, ...file }) => file) };
}

function listAddedFiles(projectId) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  return { ok: true, ...addedFilesAtRoot(project.root) };
}

/** Pick a non-destructive destination such as "brief (2).pdf" on collisions. */
function uniqueAddedFilePath(dirPath, name) {
  const first = path.join(dirPath, name);
  if (!fs.existsSync(first)) return first;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; ; n++) {
    const candidate = path.join(dirPath, `${stem} (${n})${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

/**
 * Copy dropped files into <project>/added-files without overwriting anything.
 * Source paths come from Electron's webUtils.getPathForFile; main still
 * validates every one before touching the project folder.
 */
async function addProjectFiles(projectId, sourcePaths) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  if (!Array.isArray(sourcePaths) || !sourcePaths.length) return { error: 'No files were dropped' };

  const dirPath = path.join(project.root, ADDED_FILES_DIR);
  const added = [];
  const errors = [];
  const seen = new Set();
  for (const raw of sourcePaths) {
    const source = typeof raw === 'string' && path.isAbsolute(raw) ? path.resolve(raw) : '';
    if (!source) {
      errors.push(`${path.basename(String(raw || 'File')) || 'File'}: Source path must be absolute`);
      continue;
    }
    if (seen.has(source)) continue;
    seen.add(source);
    const label = path.basename(source) || String(raw || 'File');
    try {
      const stat = await fs.promises.lstat(source);
      if (!stat.isFile()) throw new Error('Only files can be added');
      await fs.promises.mkdir(dirPath, { recursive: true });
      const dirStat = await fs.promises.lstat(dirPath);
      if (!dirStat.isDirectory()) throw new Error(`${ADDED_FILES_DIR} must be a regular folder`);
      const [rootReal, dirReal] = await Promise.all([
        fs.promises.realpath(project.root),
        fs.promises.realpath(dirPath),
      ]);
      if (path.dirname(dirReal) !== rootReal) throw new Error(`${ADDED_FILES_DIR} must be inside the project folder`);
      const destination = uniqueAddedFilePath(dirPath, label);
      await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      added.push(path.basename(destination));
    } catch (err) {
      errors.push(`${label}: ${err.message}`);
    }
  }
  if (added.length) notifyRendererProjectsChanged();
  return { ok: true, ...addedFilesAtRoot(project.root), added, errors };
}

/**
 * Put uploaded bytes into <project>/added-files under a base name, with the
 * same rules and answer as addProjectFiles: nothing is overwritten (a clash
 * becomes "name (2).ext"), the folder must be a real one inside the project.
 */
async function addProjectFileBytes(projectId, name, bytes) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  if (!Buffer.isBuffer(bytes)) return { error: 'No file was sent' };
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || name.includes('\0') || path.basename(name) !== name || name.includes('\\')) {
    return { error: 'The name must be a file name without folders' };
  }

  const dirPath = path.join(project.root, ADDED_FILES_DIR);
  const added = [];
  const errors = [];
  try {
    await fs.promises.mkdir(dirPath, { recursive: true });
    const dirStat = await fs.promises.lstat(dirPath);
    if (!dirStat.isDirectory()) throw new Error(`${ADDED_FILES_DIR} must be a regular folder`);
    const [rootReal, dirReal] = await Promise.all([
      fs.promises.realpath(project.root),
      fs.promises.realpath(dirPath),
    ]);
    if (path.dirname(dirReal) !== rootReal) throw new Error(`${ADDED_FILES_DIR} must be inside the project folder`);
    const destination = uniqueAddedFilePath(dirPath, name);
    // 'wx' fails rather than overwrite, as COPYFILE_EXCL does for dropped files.
    await fs.promises.writeFile(destination, bytes, { flag: 'wx' });
    added.push(path.basename(destination));
  } catch (err) {
    errors.push(`${name}: ${err.message}`);
  }
  if (added.length) notifyRendererProjectsChanged();
  return { ok: true, ...addedFilesAtRoot(project.root), added, errors };
}

/**
 * Replace the managed block in one brief file. When the markers are missing —
 * the user deleted them — the block goes back at the top, where a new brief
 * puts it, and the user's own text stays below.
 */
function syncBriefFile(filePath, block) {
  if (!fs.existsSync(filePath)) return false;
  const text = fs.readFileSync(filePath, 'utf8');
  // Remove every complete block, not just the first. Do not let an unclosed
  // legacy header consume a later block (or the user's notes between them).
  let inserted = false;
  const replacement = () => {
    if (inserted) return '';
    inserted = true;
    return block.trimEnd() + '\n';
  };
  let next = text.replace(/<!-- switchboard:managed -->(?:(?!<!-- switchboard:managed -->)[\s\S])*?<!-- \/switchboard:managed -->\r?\n?/g, replacement);
  // Older briefs left the outer managed marker open and owned only this
  // header plus individually delimited rules/folders sections. Keep any text
  // outside those sections, including notes after the final folders marker.
  next = next.replace(/<!-- switchboard:managed -->\r?\n<!-- Managed by Switchboard: this block is replaced on update\. Put your own notes outside it\. -->\r?\n# [^\r\n]*\r?\nProject folder: [^\r\n]*\r?\n\s*(?=<!-- switchboard:rules -->)/g, replacement);
  next = next.replace(/<!-- switchboard:(rules|folders) -->[\s\S]*?<!-- \/switchboard:\1 -->\r?\n?/g, '');
  if (!inserted) next = block.trimEnd() + '\n\n' + next.trimStart();
  if (next !== text) fs.writeFileSync(filePath, next, 'utf8');
  return true;
}

/**
 * Keep the managed block in CLAUDE.md and AGENTS.md current — the title, the
 * project folder, the working rules and the attached-folder list. Generated
 * instructions belong only in the project root, never in attached repos. (The
 * one thing written in an attached repo is knowledge.js's block in .cbmignore,
 * and only when another folder with a graph of its own sits inside it.)
 */
async function syncProjectBrief(projectId) {
  const project = db.getProject(projectId);
  if (!project) return;
  const folders = db.listProjectFolders(projectId);
  const block = managedBlock(project.name, project.root, folders.map(f => f.path), extraBriefSections(projectId));
  for (const file of BRIEF_FILES) {
    try { syncBriefFile(path.join(project.root, file), block); } catch (err) {
      log.error?.(`[projects] could not update ${file} in ${project.root}`, err);
    }
  }
}

/**
 * Bring every project's brief up to date at startup, so a Switchboard upgrade
 * that changes the working rules reaches projects that already exist. Each
 * file is only written when its text actually changed, so this is normally a
 * no-op. A project made before environment files existed gets its
 * local.env.sh here; one that has it is never touched.
 */
async function syncAllProjectBriefs() {
  let projectList = [];
  try { projectList = db.listProjects() || []; } catch (err) {
    log.error?.('[projects] could not list projects to sync briefs', err);
    return;
  }
  for (const project of projectList) {
    try { await syncProjectBrief(project.id); } catch (err) {
      log.error?.(`[projects] could not sync the brief for ${project.name}`, err);
    }
    try { ensureProjectEnvFile(project); } catch (err) {
      log.error?.(`[projects] could not create ${ENV_FILE_NAME} for ${project.name}`, err);
    }
  }
}

// --- Environment files ---
//
// Every project folder has a local.env.sh and an attached folder can have one
// of its own (env-files-model.js). Before a session or a terminal starts, its
// shell sources the ones envFilesFor() lists (main.js open-terminal).

/** Write the project folder's local.env.sh when it is missing; never creates the folder. */
function ensureProjectEnvFile(project) {
  if (!project?.root || !isDirectory(project.root)) return false;
  return writeIfMissing(path.join(project.root, ENV_FILE_NAME), ENV_FILE_TEMPLATE);
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** The project folder, then each attached folder in its order, once each: where an environment file can be. */
function envFileDirs(project) {
  const dirs = [{ path: project.root, kind: 'project' }];
  const seen = new Set([realOrResolved(project.root)]);
  for (const folder of db.listProjectFolders(project.id)) {
    const real = realOrResolved(folder.path);
    if (seen.has(real)) continue;
    seen.add(real);
    dirs.push({ path: folder.path, kind: folder.mode === 'worktree' ? 'worktree' : 'folder' });
  }
  return dirs;
}

/**
 * The attached folder an outside worktree belongs to (one made in the
 * Worktrees tab next to the repository): the folder of the same repository,
 * the checkout itself before another worktree of it. Empty when there is none.
 */
async function worktreeOwner(realCwd, folders) {
  let common;
  try { common = realOrResolved(await git.gitCommonDir(realCwd)); } catch { return []; }
  const owners = [];
  for (const folder of folders) {
    try {
      if (realOrResolved(await git.gitCommonDir(folder.path)) === common) owners.push(folder);
    } catch {}
  }
  owners.sort((a, b) => (a.mode === 'worktree') - (b.mode === 'worktree'));
  return owners.slice(0, 1);
}

/**
 * The environment files a session started in cwd sources, in order, only the
 * ones that exist. In the project folder (or a folder inside it that is not
 * attached): only the project's. In an attached folder: the project's, then
 * that folder's, from the outermost when attached folders nest, so the
 * innermost wins. A worktree made outside its repository counts as the
 * repository's folder.
 */
async function envFilesFor(projectId, cwd) {
  const project = db.getProject(projectId);
  if (!project) return [];
  const real = realOrResolved(cwd || project.root);
  const folders = db.listProjectFolders(projectId);
  let owners = folders.filter(folder => isInside(real, realOrResolved(folder.path)));
  if (!owners.length && !isInside(real, realOrResolved(project.root))) owners = await worktreeOwner(real, folders);
  owners.sort((a, b) => realOrResolved(a.path).length - realOrResolved(b.path).length);
  const files = [];
  const seen = new Set();
  for (const dir of [project.root, ...owners.map(folder => folder.path)]) {
    const filePath = path.join(dir, ENV_FILE_NAME);
    const key = realOrResolved(filePath);
    if (seen.has(key) || !isFile(filePath)) continue;
    seen.add(key);
    files.push(filePath);
  }
  return files;
}

/**
 * The Env tab's list: the project folder and each attached folder, with its
 * file, whether that exists, and whether Git ignores it (null outside a
 * repository), since a file of secrets in a repository could be committed.
 */
async function envFilesState(projectId) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const entries = await Promise.all(envFileDirs(project).map(async dir => {
    const filePath = path.join(dir.path, ENV_FILE_NAME);
    return { ...dir, filePath, exists: isFile(filePath), gitIgnored: await git.isIgnored(dir.path, ENV_FILE_NAME) };
  }));
  return { ok: true, fileName: ENV_FILE_NAME, entries };
}

function envFileDir(projectId, folderPath) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const dir = typeof folderPath === 'string' ? envFileDirs(project).find(item => item.path === folderPath) : null;
  if (!dir) return { error: 'Not the project folder or one of its folders' };
  return { dir };
}

/** Make the local.env.sh of the project folder or of an attached folder, from the template; never over one. */
function createEnvFile(projectId, folderPath) {
  const { dir, error } = envFileDir(projectId, folderPath);
  if (error) return { error };
  const filePath = path.join(dir.path, ENV_FILE_NAME);
  try {
    fs.writeFileSync(filePath, ENV_FILE_TEMPLATE, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    return { error: err.code === 'EEXIST' ? `${ENV_FILE_NAME} already exists` : `Could not create ${ENV_FILE_NAME}: ${err.message}` };
  }
  return { ok: true, filePath };
}

/** Keep a folder's local.env.sh out of Git in this clone only (info/exclude), when the user asks. */
async function excludeEnvFile(projectId, folderPath) {
  const { dir, error } = envFileDir(projectId, folderPath);
  if (error) return { error };
  try {
    return { ok: true, ...(await git.excludeLocally(dir.path, ENV_FILE_NAME)) };
  } catch (err) {
    return { error: `Could not exclude ${ENV_FILE_NAME}: ${err.message}` };
  }
}

/**
 * Save the brief from the project page. CLAUDE.md and AGENTS.md always carry
 * the same text in the project root. The managed folder block is re-synced, which
 * puts it back if the user deleted it. Returns the text as written.
 */
async function saveBrief(projectId, content) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  if (typeof content !== 'string') return { error: 'Brief must be text' };
  const text = content.endsWith('\n') || content === '' ? content : content + '\n';
  try {
    for (const file of BRIEF_FILES) fs.writeFileSync(path.join(project.root, file), text, 'utf8');
  } catch (err) {
    return { error: `Could not write the brief: ${err.message}` };
  }
  await syncProjectBrief(projectId);
  const saved = fs.readFileSync(path.join(project.root, 'CLAUDE.md'), 'utf8');
  return { ok: true, content: saved };
}

// --- Validation helpers ---

function isDirectory(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function normalizeFolderSpec(spec) {
  if (!spec || typeof spec !== 'object') return { error: 'Folder must be an object' };
  const folderPath = typeof spec.path === 'string' ? spec.path.trim() : '';
  if (!folderPath || !path.isAbsolute(folderPath)) return { error: 'Folder path must be absolute' };
  if (!isDirectory(folderPath)) return { error: `Not a directory: ${folderPath}` };
  const mode = spec.mode || 'in-place';
  if (!FOLDER_MODES.has(mode)) return { error: `Unknown folder mode: ${mode}` };
  // Only a worktree needs .env copied; an in-place folder already has its own.
  const copyEnv = mode === 'worktree' && Array.isArray(spec.copyEnv)
    ? spec.copyEnv.filter(name => typeof name === 'string')
    : [];
  return { path: path.resolve(folderPath), mode, branch: typeof spec.branch === 'string' ? spec.branch.trim() : '', copyEnv };
}

// realpath of the longest existing ancestor, with the rest joined back on.
// A session cwd may be a directory that no longer exists (a removed worktree),
// and on macOS /var is a symlink to /private/var, so comparing a resolved
// path against a realpath'd root would miss.
function realOrResolved(p) {
  const resolved = path.resolve(p);
  let current = resolved;
  const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync(current), ...tail); } catch {}
    const parent = path.dirname(current);
    if (parent === current) return resolved;
    tail.unshift(path.basename(current));
    current = parent;
  }
}

function isInside(child, parent) {
  if (child === parent) return true;
  return child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

// --- Tree node shape handed to the renderer ---

function trackNode(row) {
  return {
    id: row.id, projectId: row.projectId, name: row.name,
    cwd: row.cwd || null, cli: row.cli || null, status: row.status || 'active',
    sortOrder: row.sortOrder || 0, created: row.created,
    sessions: [],
  };
}

/** A schedule row as the renderer sees it: booleans, nulls, and nothing it cannot use. */
function scheduleNode(row) {
  return {
    id: row.id, name: row.name,
    projectId: row.projectId || null, trackId: row.trackId || null, cwd: row.cwd || null,
    prompt: row.prompt,
    every: row.every, atHour: row.atHour ?? null, atMinute: row.atMinute ?? null,
    weekday: row.weekday ?? null, cron: row.cron || null,
    cli: row.cli || null, enabled: !!row.enabled, catchUp: !!row.catchUp,
    sessionConfig: row.sessionConfig || {},
    sourceFile: row.sourceFile || null,
    lastRunAt: row.lastRunAt || null, lastSessionId: row.lastSessionId || null,
    created: row.created,
  };
}

function projectNode(row, folderRows = [], trackRows = [], scheduleRows = []) {
  const added = addedFilesAtRoot(row.root);
  const iconFile = projectIcons.findIcon(projectIconsDir(), row.id, row.icon);
  return {
    id: row.id, name: row.name, slug: row.slug, root: row.root,
    // The version of its picture, which a phone asks for with get-project-icon,
    // and the file the window shows. Both null: the square shows the initials.
    icon: iconFile ? row.icon : null,
    iconUrl: iconFile ? pathToFileURL(iconFile).href : null,
    status: row.status || 'active',
    sharedBranch: row.sharedBranch === undefined ? true : !!row.sharedBranch,
    branchName: row.branchName || null,
    defaultCwd: row.defaultCwd || null,
    snoozedUntil: row.snoozedUntil || null,
    snoozedAt: row.snoozedAt || null,
    starred: !!row.starred,
    // Its place in the Starred section (pinned-order.js), null until a drag.
    starRank: row.starred && Number.isInteger(row.starRank) ? row.starRank : null,
    created: row.created, modified: row.modified,
    lastActivity: null, sessionCount: 0,
    addedFilesPath: added.dirPath,
    addedFiles: added.files,
    // The page marks its Note button while this holds.
    hasNote: hasNote(row.root),
    folders: folderRows.map(f => ({
      path: f.path, mode: f.mode || 'in-place', sourcePath: f.sourcePath || null,
      branch: f.branch || null, sortOrder: f.sortOrder || 0,
    })),
    tracks: trackRows.map(trackNode),
    schedules: scheduleRows.map(scheduleNode),
    sessions: [],
  };
}

function loadProjectNode(id) {
  const row = db.getProject(id);
  if (!row) return null;
  return projectNode(row, db.listProjectFolders(id), db.listTracks(id), db.listSchedulesByProject(id));
}

// --- Create / update / delete ---

async function createProject(spec) {
  const name = typeof spec?.name === 'string' ? spec.name.trim() : '';
  if (!name) return { error: 'Project name is required' };

  const folders = [];
  for (const raw of (Array.isArray(spec.folders) ? spec.folders : [])) {
    const normalized = normalizeFolderSpec(raw);
    if (normalized.error) return { error: normalized.error };
    if (folders.some(f => f.path === normalized.path)) continue;
    folders.push(normalized);
  }
  const branchName = typeof spec.branchName === 'string' && spec.branchName.trim() ? spec.branchName.trim() : null;
  if (branchName && !BRANCH_NAME_RE.test(branchName)) return { error: `Invalid branch name: ${branchName}` };
  let template = null;
  if (spec.template) {
    template = readTemplate(spec.template);
    if (!template) return { error: `Unknown template: ${spec.template}` };
  }

  const slug = uniqueSlug(name);
  const rootDir = projectsRoot();
  const root = path.join(rootDir, slug);
  if (fs.existsSync(root)) {
    return { error: `A folder named "${slug}" already exists in ${rootDir}` };
  }

  // In-place folders are listed in the brief right away; worktree folders
  // are added after the row exists, since their path is only known once the
  // checkout is made.
  const inPlace = folders.filter(f => f.mode === 'in-place');
  try {
    fs.mkdirSync(root, { recursive: true });
    const header = template ? applyTemplate(template, root, { name, slug, root }) : null;
    writeProjectFiles(root, name, inPlace.map(f => f.path), header);
  } catch (err) {
    return { error: `Could not create ${root}: ${err.message}` };
  }

  const now = new Date().toISOString();
  const row = {
    id: crypto.randomUUID(), name, slug, root,
    status: 'active',
    sharedBranch: spec.sharedBranch === undefined ? true : !!spec.sharedBranch,
    branchName,
    created: now, modified: now,
  };
  db.insertProject(row);
  inPlace.forEach((f, i) => db.upsertProjectFolder({ projectId: row.id, path: f.path, mode: 'in-place', sortOrder: i }));
  // A template's tracks start in the project folder and inherit the default CLI
  // unless the template names one.
  if (template) {
    template.tracks.forEach((t, i) => db.insertTrack({
      id: crypto.randomUUID(), projectId: row.id, name: t.name, cwd: null,
      cli: t.cli && isHarnessId(t.cli) ? t.cli : null, status: 'active', sortOrder: i, created: now,
    }));
  }
  projectCreated(row.id);
  for (const f of inPlace) folderChanged(row.id, { path: f.path, mode: 'in-place' }, 'attached');

  const errors = [];
  const worktrees = folders.filter(f => f.mode === 'worktree');
  // Two repositories of the same name (nested ones, often) get a folder each.
  const dirNames = uniqueNames(worktrees.map(f => path.basename(f.path)));
  for (const [i, f] of worktrees.entries()) {
    const spec = { path: f.path, branch: f.branch, copyEnv: f.copyEnv, dirName: dirNames[i] };
    const result = await attachWorktree(db.getProject(row.id), spec, { notify: false });
    if (result.error) errors.push(`${f.path}: ${result.error}`);
  }

  log.info?.(`[projects] created "${name}" at ${root}`);
  refreshPlanWatchers();
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(row.id), errors };
}

function updateProject(id, patch) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  const clean = {};
  if (typeof patch?.name === 'string') {
    const name = patch.name.trim();
    if (!name) return { error: 'Project name is required' };
    clean.name = name;
  }
  if (patch?.status !== undefined) {
    if (!PROJECT_STATUSES.has(patch.status)) return { error: `Unknown status: ${patch.status}` };
    clean.status = patch.status;
  }
  if (patch?.sharedBranch !== undefined) clean.sharedBranch = !!patch.sharedBranch;
  if (patch?.starred !== undefined) {
    clean.starred = !!patch.starred;
    // Starred or unstarred, it loses its place: starred again, it comes after the ordered ones.
    if (clean.starred !== !!row.starred) clean.starRank = null;
  }
  if (patch?.branchName !== undefined) {
    clean.branchName = typeof patch.branchName === 'string' && patch.branchName.trim() ? patch.branchName.trim() : null;
  }
  if (patch?.defaultCwd !== undefined) {
    const cwd = normalizeCwdWithinProject(row, patch.defaultCwd);
    if (cwd.error) return { error: cwd.error };
    clean.defaultCwd = cwd.cwd;
  }
  if (patch?.snoozedUntil !== undefined) {
    const snooze = normalizeSnooze(row, patch.snoozedUntil, clean.status || row.status);
    if (snooze.error) return { error: snooze.error };
    Object.assign(clean, snooze);
  } else if (clean.status === 'done' && row.snoozedUntil) {
    // Finishing a project ends its snooze; Done is not a place to wake up into.
    clean.snoozedUntil = null;
    clean.snoozedAt = null;
  }
  if (!Object.keys(clean).length) return { ok: true, project: loadProjectNode(id) };
  // A star is not work on the project: it leaves the modified time alone.
  if (Object.keys(clean).some(key => key !== 'starred' && key !== 'starRank')) clean.modified = new Date().toISOString();
  db.updateProject(id, clean);
  // The brief's title comes from the project name, so a rename rewrites it.
  if (clean.name) syncProjectBrief(id).catch(err => log.error?.('[projects] could not retitle the brief', err));
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(id) };
}

/**
 * The Starred section in the order given, from a drag in the sidebar or on a
 * phone (pinned-order.js): the first one is 0. A project not starred keeps no
 * place. Like a star, an order is not work on a project.
 */
function setStarredOrder(ids) {
  if (!Array.isArray(ids)) return { error: 'The order is a list of projects' };
  const rows = ids.map(id => (typeof id === 'string' ? db.getProject(id) : null));
  if (rows.some(row => !row)) return { error: 'Unknown project in the order' };
  rows.forEach((row, rank) => { if (row.starred) db.updateProject(row.id, { starRank: rank }); });
  notifyRendererProjectsChanged();
  return { ok: true };
}

/**
 * A snooze is a wake time in the future, or null to wake now. Snoozing again
 * to the same instant keeps the original snoozedAt, so a repeated click does
 * not churn the row. Only visibility changes: sessions keep running.
 */
function normalizeSnooze(row, value, status) {
  if (value === null || value === '') return { snoozedUntil: null, snoozedAt: null };
  if (typeof value !== 'string') return { error: 'Wake time must be an ISO date' };
  const wake = Date.parse(value);
  if (!Number.isFinite(wake)) return { error: 'Wake time must be an ISO date' };
  if (wake <= Date.now()) return { error: 'Wake time must be in the future' };
  if (status === 'done') return { error: 'A finished project cannot be snoozed' };
  const iso = new Date(wake).toISOString();
  const sameWake = row.snoozedUntil && Date.parse(row.snoozedUntil) === wake && row.snoozedAt;
  return { snoozedUntil: iso, snoozedAt: sameWake ? row.snoozedAt : new Date().toISOString() };
}

/**
 * The project's picture: a base64 PNG the window made (public/project-icon.js),
 * or null to show the initials again. Like a star, it is not work on the
 * project: the modified time stays.
 */
function setProjectIcon(id, png) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  let version = null;
  if (png !== null) {
    const decoded = projectIcons.decodeIcon(png);
    if (decoded.error) return { error: decoded.error };
    try {
      version = projectIcons.writeIcon(projectIconsDir(), id, decoded.bytes);
    } catch (err) {
      return { error: `Could not save the icon: ${err.message}` };
    }
  }
  db.updateProject(id, { icon: version });
  try {
    projectIcons.removeIcons(projectIconsDir(), id, version);
  } catch (err) {
    log.error?.('[projects] could not remove an old icon', err);
  }
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(id) };
}

/** The picture as a data: URL, for a phone, which cannot read the file. */
function projectIcon(id) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  const file = projectIcons.findIcon(projectIconsDir(), id, row.icon);
  if (!file) return { ok: true, icon: null, dataUrl: null };
  return { ok: true, icon: row.icon, dataUrl: `data:image/png;base64,${fs.readFileSync(file).toString('base64')}` };
}

/** Rows and its picture only. The folder on disk and every session stay. */
function deleteProject(id) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  const folders = db.listProjectFolders(id);
  db.deleteProject(id);
  try {
    projectIcons.removeIcons(projectIconsDir(), id);
  } catch (err) {
    log.error?.('[projects] could not remove the icon', err);
  }
  log.info?.(`[projects] removed "${row.name}" (folder kept at ${row.root})`);
  for (const folder of folders) folderChanged(id, folder, 'detached');
  projectDeleted(id, row.root);
  refreshPlanWatchers();
  notifyRendererProjectsChanged();
  return { ok: true, root: row.root };
}

async function attachFolder(id, spec) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  const normalized = normalizeFolderSpec(spec);
  if (normalized.error) return { error: normalized.error };
  if (normalized.mode === 'worktree') return attachWorktree(row, normalized);
  const existing = db.listProjectFolders(id);
  if (existing.some(f => f.path === normalized.path)) return { ok: true, project: loadProjectNode(id) };
  const sortOrder = existing.reduce((max, f) => Math.max(max, f.sortOrder || 0), -1) + 1;
  db.upsertProjectFolder({ projectId: id, path: normalized.path, mode: 'in-place', sortOrder });
  db.updateProject(id, { modified: new Date().toISOString() });
  await syncProjectBrief(id);
  folderChanged(id, { path: normalized.path, mode: 'in-place' }, 'attached');
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(id) };
}

// --- .env files ---
//
// git worktree add checks out tracked files only, so a repository's .env stays
// behind in the source checkout and the new worktree cannot run the app. The
// new project dialog lists what it found and the user picks; nothing is copied
// unless a name was asked for.

/** A sample file is listed but never picked by default: it is usually tracked already. */
function isEnvSample(name) {
  return /^\.env\.(example|sample|template|dist)$/i.test(path.basename(name));
}

/**
 * The .env files recursively within a folder: `.env` and `.env.*`, sorted, files
 * only, as relative paths. Hidden directories, dependency folders and symlinks are skipped.
 * Big files are left out — a .env is a few lines, and anything large
 * under that name is something else.
 */
function listEnvFiles(dir) {
  const root = typeof dir === 'string' ? path.resolve(dir.trim()) : '';
  if (!root || !isDirectory(root)) return [];
  const names = [];
  const pending = [''];
  while (pending.length) {
    const relativeDir = pending.pop();
    let entries;
    try { entries = fs.readdirSync(path.join(root, relativeDir), { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const relativePath = path.join(relativeDir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !ENV_SKIP_DIRS.has(entry.name)) pending.push(relativePath);
        continue;
      }
      // Do not follow symlinks, including links to directories outside the repo.
      if (!entry.isFile()) continue;
      if (entry.name !== '.env' && !entry.name.startsWith('.env.')) continue;
      try { if (fs.statSync(path.join(root, relativePath)).size > ENV_FILE_MAX_BYTES) continue; } catch { continue; }
      names.push(relativePath);
    }
  }
  names.sort();
  return names;
}

/** The names the dialog ticks for the user: everything but the samples. */
function defaultEnvSelection(dir) {
  return listEnvFiles(dir).filter(name => !isEnvSample(name));
}

/**
 * Copy the named .env files from one folder to another. A name the source
 * does not actually have is ignored, so the renderer can never name a path of
 * its own, and an existing destination is never overwritten.
 */
function copyEnvFiles(source, target, names) {
  const wanted = Array.isArray(names) ? names : [];
  if (!wanted.length) return { copied: [], skipped: [] };
  const available = new Set(listEnvFiles(source));
  const copied = [];
  const skipped = [];
  for (const name of wanted) {
    if (!available.has(name)) { skipped.push(name); continue; }
    const dest = path.join(target, name);
    if (fs.existsSync(dest)) { skipped.push(name); continue; }
    try {
      // Create missing parents, but never copy through a destination symlink.
      let parent = target;
      for (const part of name.split(path.sep).slice(0, -1)) {
        parent = path.join(parent, part);
        try { fs.mkdirSync(parent); } catch (err) { if (err.code !== 'EEXIST') throw err; }
        const stat = fs.lstatSync(parent);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe destination directory');
      }
      fs.copyFileSync(path.join(source, name), dest, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dest, fs.statSync(path.join(source, name)).mode & 0o777);
      copied.push(name);
    } catch (err) {
      log.error?.(`[projects] could not copy ${name} into ${target}`, err);
      skipped.push(name);
    }
  }
  return { copied, skipped };
}

/** The branch a project's worktrees use: one shared name, or per folder. */
function worktreeBranchFor(project, requested) {
  if (project.sharedBranch === undefined || project.sharedBranch) return project.branchName || project.slug;
  return (typeof requested === 'string' && requested.trim()) ? requested.trim() : project.slug;
}

/**
 * Check a repository out under <project>/repos/<name> (its folder's name, or
 * spec.dirName) on the project's branch and attach that checkout. Git creates
 * the branch and worktree registration; Switchboard writes no instruction files
 * or ignore rules in the repository.
 */
async function attachWorktree(project, spec, { notify = true } = {}) {
  const source = typeof spec?.path === 'string' ? path.resolve(spec.path.trim()) : '';
  if (!source || !isDirectory(source)) return { error: `Not a directory: ${source || spec?.path}` };
  let top;
  try { top = await git.repoRoot(source); } catch { return { error: `${source} is not inside a git repository` }; }
  if (realOrResolved(top) !== realOrResolved(source)) {
    return { error: `${source} is not the root of a git repository (${top} is)` };
  }
  const branch = worktreeBranchFor(project, spec.branch);
  if (!BRANCH_NAME_RE.test(branch)) return { error: `Invalid branch name: ${branch}` };

  const existing = db.listProjectFolders(project.id);
  if (existing.some(f => f.sourcePath === source)) return { error: 'That repository is already attached on a branch' };
  const target = path.join(project.root, REPOS_DIR, spec.dirName || path.basename(source));
  if (fs.existsSync(target)) return { error: `${target} already exists` };
  if (existing.some(f => f.path === target)) return { error: 'That folder is already attached' };

  try {
    fs.mkdirSync(path.join(project.root, REPOS_DIR), { recursive: true });
    await git.worktreeAdd(source, target, branch);
  } catch (err) {
    return { error: `git worktree add failed: ${err.message}` };
  }

  // The checkout has tracked files only. Bring the .env files the user picked
  // across so a session in the worktree can run the app. Never fatal: the
  // worktree is attached either way.
  const env = copyEnvFiles(source, target, spec.copyEnv);
  if (env.copied.length) log.info?.(`[projects] copied ${env.copied.join(', ')} into ${target}`);

  const sortOrder = existing.reduce((max, f) => Math.max(max, f.sortOrder || 0), -1) + 1;
  db.upsertProjectFolder({ projectId: project.id, path: target, mode: 'worktree', sourcePath: source, branch, sortOrder });
  db.updateProject(project.id, { modified: new Date().toISOString() });
  await syncProjectBrief(project.id);
  log.info?.(`[projects] worktree ${target} on ${branch} from ${source}`);
  folderChanged(project.id, { path: target, mode: 'worktree', sourcePath: source, branch }, 'attached');
  if (notify) notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(project.id), folder: { path: target, mode: 'worktree', sourcePath: source, branch }, copiedEnv: env.copied };
}

/**
 * Detach a folder. For a worktree folder, removeWorktree also deletes the
 * checkout (never the branch); a dirty checkout is refused with dirty: true
 * unless force is set, so the caller can ask before losing changes.
 */
async function detachFolder(id, folderPath, opts = {}) {
  const row = db.getProject(id);
  if (!row) return { error: 'Project not found' };
  const folder = db.listProjectFolders(id).find(f => f.path === folderPath) || null;
  let worktreeRemoved = false;
  if (folder?.mode === 'worktree') {
    if (opts.removeWorktree && fs.existsSync(folder.path)) {
      try {
        await git.worktreeRemove(folder.sourcePath, folder.path, { force: !!opts.force });
        worktreeRemoved = true;
      } catch (err) {
        return { error: `Could not remove the worktree: ${err.message}`, dirty: git.isDirtyWorktreeError(err) };
      }
    }
  }
  db.deleteProjectFolder(id, folderPath);
  // A default or track cwd that pointed into the detached folder falls back
  // to the project folder rather than a place the project no longer works in.
  if (row.defaultCwd && isInside(realOrResolved(row.defaultCwd), realOrResolved(folderPath))) {
    db.updateProject(id, { defaultCwd: null });
  }
  for (const track of db.listTracks(id)) {
    if (track.cwd && isInside(realOrResolved(track.cwd), realOrResolved(folderPath))) db.updateTrack(track.id, { cwd: null });
  }
  db.updateProject(id, { modified: new Date().toISOString() });
  await syncProjectBrief(id);
  if (folder) folderChanged(id, folder, 'detached');
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(id), worktreeRemoved };
}

/** Source repository of a project worktree folder, for task inheritance. */
function worktreeParentFor(folderPath) {
  if (!folderPath) return null;
  const folder = db.listAllProjectFolders().find(f => f.mode === 'worktree' && f.path === folderPath);
  return folder?.sourcePath || null;
}

/**
 * Attach a worktree that already exists (made in the Worktrees tab, by Claude,
 * or by hand) as a worktree folder of the project. Git is not run: the
 * caller has checked that folderPath is a worktree of sourcePath.
 */
async function registerWorktreeFolder(projectId, { path: folderPath, sourcePath, branch } = {}) {
  const row = db.getProject(projectId);
  if (!row) return { error: 'Project not found' };
  const target = typeof folderPath === 'string' ? path.resolve(folderPath) : '';
  const source = typeof sourcePath === 'string' ? path.resolve(sourcePath) : '';
  if (!target || !isDirectory(target)) return { error: `Not a directory: ${folderPath}` };
  if (!source || !isDirectory(source)) return { error: `Not a directory: ${sourcePath}` };
  const existing = db.listProjectFolders(projectId);
  if (existing.some(f => realOrResolved(f.path) === realOrResolved(target))) return { error: 'That folder is already attached' };
  const sortOrder = existing.reduce((max, f) => Math.max(max, f.sortOrder || 0), -1) + 1;
  const folder = { path: target, mode: 'worktree', sourcePath: source, branch: typeof branch === 'string' ? branch : '' };
  db.upsertProjectFolder({ projectId, ...folder, sortOrder });
  db.updateProject(projectId, { modified: new Date().toISOString() });
  await syncProjectBrief(projectId);
  folderChanged(projectId, folder, 'attached');
  notifyRendererProjectsChanged();
  return { ok: true, project: loadProjectNode(projectId), folder };
}

/**
 * A folder of the project moved on disk (git worktree move): carry its row,
 * and the default and track cwds that pointed inside it, to the new path.
 * Sessions keep the cwd they ran in; only what starts new sessions moves.
 */
async function moveFolderPath(projectId, fromPath, toPath) {
  const row = db.getProject(projectId);
  if (!row) return { error: 'Project not found' };
  const from = path.resolve(String(fromPath || ''));
  const to = path.resolve(String(toPath || ''));
  const moveInside = (cwd) => {
    if (!cwd) return null;
    const resolved = path.resolve(cwd);
    if (resolved !== from && !isInside(resolved, from)) return null;
    return path.join(to, path.relative(from, resolved));
  };
  const folder = db.listProjectFolders(projectId).find(f => path.resolve(f.path) === from);
  if (folder) {
    db.deleteProjectFolder(projectId, folder.path);
    db.upsertProjectFolder({ ...folder, projectId, path: to });
  }
  const defaultCwd = moveInside(row.defaultCwd);
  if (defaultCwd) db.updateProject(projectId, { defaultCwd });
  for (const track of db.listTracks(projectId)) {
    const cwd = moveInside(track.cwd);
    if (cwd) db.updateTrack(track.id, { cwd });
  }
  db.updateProject(projectId, { modified: new Date().toISOString() });
  if (folder) {
    await syncProjectBrief(projectId);
    folderChanged(projectId, folder, 'detached');
    folderChanged(projectId, { ...folder, path: to }, 'attached');
  }
  notifyRendererProjectsChanged();
  return { ok: true, moved: !!folder, project: loadProjectNode(projectId) };
}

// --- Launch context ---

/**
 * Extra directories for a session that belongs to a project: the project
 * folder and every attached folder, except the cwd itself and anything
 * already under it. A parent of the cwd (the project folder above a worktree,
 * a repo above a track that starts in one of its subfolders) is added too:
 * the CLI only edits under the cwd unless told otherwise, and the plan and
 * todos live in the project folder. Claude loads CLAUDE.md from added
 * directories when CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD is set, so a
 * session started in a repo still gets the brief and a session started in the
 * project folder sees each repo's instructions.
 */
function launchContext(projectId, cwd) {
  const project = db.getProject(projectId);
  if (!project) return null;
  const real = realOrResolved(cwd || project.root);
  const folders = db.listProjectFolders(projectId);
  const candidates = [project.root, ...folders.map(f => f.path)];
  const addDirs = [];
  for (const p of candidates) {
    const realP = realOrResolved(p);
    if (realP === real || isInside(realP, real)) continue;
    if (!addDirs.includes(p)) addDirs.push(p);
  }
  // Starting inside a project worktree: the caller must not ask the CLI for
  // another worktree on top of it.
  const worktree = folders.some(f => f.mode === 'worktree' && isInside(real, realOrResolved(f.path)));
  return {
    addDirs,
    env: addDirs.length ? { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1' } : {},
    worktree,
  };
}

/** addDirs travels as a comma-separated string (see harnesses buildLaunchArgs). */
function mergeAddDirs(existing, extra) {
  const list = String(existing || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const dir of extra || []) if (!list.includes(dir)) list.push(dir);
  return list.join(',');
}

// --- Tracks ---

/**
 * Where sessions start, for a project's default or a track. It has to be the
 * project folder, an attached folder, or somewhere inside one of them; null
 * means "not set" (the project folder, or for a track the project's default).
 * Returns { cwd } or { error }.
 */
function normalizeCwdWithinProject(project, cwd) {
  if (cwd === undefined || cwd === null || cwd === '') return { cwd: null };
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return { error: 'Folder must be an absolute path' };
  const resolved = path.resolve(cwd);
  if (!isDirectory(resolved)) return { error: `Not a directory: ${resolved}` };
  const real = realOrResolved(resolved);
  const allowed = [project.root, ...db.listProjectFolders(project.id).map(f => f.path)];
  if (!allowed.some(p => isInside(real, realOrResolved(p)))) {
    return { error: 'Folder must be the project folder, an attached folder, or inside one of them' };
  }
  return { cwd: resolved };
}
const normalizeTrackCwd = normalizeCwdWithinProject;

function normalizeTrackCli(cli) {
  if (cli === undefined || cli === null || cli === '') return { cli: null };
  if (typeof cli !== 'string' || !isHarnessId(cli)) return { error: `Unknown CLI: ${cli}` };
  return { cli };
}

function createTrack(projectId, spec) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const name = typeof spec?.name === 'string' ? spec.name.trim() : '';
  if (!name) return { error: 'Track name is required' };
  const cwd = normalizeTrackCwd(project, spec.cwd);
  if (cwd.error) return { error: cwd.error };
  const cli = normalizeTrackCli(spec.cli);
  if (cli.error) return { error: cli.error };
  const existing = db.listTracks(projectId);
  const sortOrder = existing.reduce((max, t) => Math.max(max, t.sortOrder || 0), -1) + 1;
  const row = {
    id: crypto.randomUUID(), projectId, name, cwd: cwd.cwd, cli: cli.cli,
    status: 'active', sortOrder, created: new Date().toISOString(),
  };
  db.insertTrack(row);
  db.updateProject(projectId, { modified: row.created });
  notifyRendererProjectsChanged();
  return { ok: true, track: trackNode(row), project: loadProjectNode(projectId) };
}

function updateTrack(id, patch) {
  const track = db.getTrack(id);
  if (!track) return { error: 'Track not found' };
  const project = db.getProject(track.projectId);
  if (!project) return { error: 'Project not found' };
  const clean = {};
  if (typeof patch?.name === 'string') {
    const name = patch.name.trim();
    if (!name) return { error: 'Track name is required' };
    clean.name = name;
  }
  if (patch?.cwd !== undefined) {
    const cwd = normalizeTrackCwd(project, patch.cwd);
    if (cwd.error) return { error: cwd.error };
    clean.cwd = cwd.cwd;
  }
  if (patch?.cli !== undefined) {
    const cli = normalizeTrackCli(patch.cli);
    if (cli.error) return { error: cli.error };
    clean.cli = cli.cli;
  }
  if (patch?.status !== undefined) {
    if (!PROJECT_STATUSES.has(patch.status)) return { error: `Unknown status: ${patch.status}` };
    clean.status = patch.status;
  }
  if (patch?.sortOrder !== undefined) clean.sortOrder = Number(patch.sortOrder) || 0;
  if (!Object.keys(clean).length) return { ok: true, track: trackNode(track) };
  db.updateTrack(id, clean);
  db.updateProject(track.projectId, { modified: new Date().toISOString() });
  notifyRendererProjectsChanged();
  return { ok: true, track: trackNode(db.getTrack(id)) };
}

/** Sessions keep their project and a snapshot of the deleted track's name. */
function deleteTrack(id, { archiveSessions = false } = {}) {
  const track = db.getTrack(id);
  if (!track) return { error: 'Track not found' };
  const sessionIds = db.deleteTrack(id, { archiveSessions }) || [];
  db.updateProject(track.projectId, { modified: new Date().toISOString() });
  notifyRendererProjectsChanged();
  return { ok: true, projectId: track.projectId, formerTrackName: track.name, sessionIds };
}

// --- Schedules ---
// A saved prompt plus a time. When it fires, the renderer starts an ordinary
// session with the prompt as its first message (initialPrompt) and the
// schedule's id on the launch options, so the session row can show where it
// came from. A row lives in exactly one place: with a projectId it belongs to
// the project view (under trackId, null = General) and runs in the track's
// cwd; without one it is a folder schedule listed on the Sessions tab under
// `cwd`. Timing is fields, not cron, except for rows imported from the old
// schedule-*.md files (every = 'cron').

const SCHEDULE_TIMING_KEYS = ['every', 'atHour', 'atMinute', 'weekday', 'cron'];

/** Validate the timing fields of a spec. Returns { timing } or { error }. */
function normalizeScheduleTiming(spec, existing = null) {
  const every = spec.every === undefined ? existing?.every : spec.every;
  if (!scheduleTime.EVERY_VALUES.has(every)) return { error: 'Pick when the task runs' };
  const pick = (key, lo, hi, fallback) => {
    const raw = spec[key] === undefined ? existing?.[key] : spec[key];
    if (raw === null || raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < lo || n > hi) return { error: `${key} must be between ${lo} and ${hi}` };
    return n;
  };
  const timing = { every, atHour: null, atMinute: null, weekday: null, cron: null };
  if (every === 'cron') {
    // Only an imported file gets here, and the dialog never edits the cron:
    // picking a preset replaces it. Keep whatever the row already has.
    const cron = spec.cron === undefined ? existing?.cron : spec.cron;
    if (typeof cron !== 'string' || cron.trim().split(/\s+/).length !== 5) return { error: 'A cron schedule needs five fields' };
    timing.cron = cron.trim();
    return { timing };
  }
  if (every === 'hour' || every === 'day' || every === 'weekdays' || every === 'week') {
    const m = pick('atMinute', 0, 59, 0);
    if (m?.error) return m;
    timing.atMinute = m;
  }
  if (every === 'day' || every === 'weekdays' || every === 'week') {
    const h = pick('atHour', 0, 23, 9);
    if (h?.error) return h;
    timing.atHour = h;
  }
  if (every === 'week') {
    const d = pick('weekday', 0, 6, 1);
    if (d?.error) return d;
    timing.weekday = d;
  }
  return { timing };
}

/** Where a schedule belongs: { projectId, trackId, cwd } or { error }. */
function normalizeSchedulePlace(spec) {
  const projectId = spec.projectId || null;
  if (projectId) {
    const project = db.getProject(projectId);
    if (!project) return { error: 'Project not found' };
    let trackId = spec.trackId || null;
    if (trackId) {
      const track = db.getTrack(trackId);
      if (!track || track.projectId !== projectId) return { error: 'Track not found in that project' };
    }
    return { projectId, trackId, cwd: null };
  }
  const cwd = typeof spec.cwd === 'string' ? spec.cwd.trim() : '';
  if (!cwd || !path.isAbsolute(cwd)) return { error: 'A folder schedule needs a folder' };
  if (!isDirectory(cwd)) return { error: `Not a directory: ${cwd}` };
  return { projectId: null, trackId: null, cwd: path.resolve(cwd) };
}

function listSchedules() {
  return db.listSchedules().map(scheduleNode);
}

function normalizeScheduleConfig(value) {
  try {
    const config = sessionConfig.normalizeByCli(value);
    for (const runtime of Object.keys(config)) {
      if (!isHarnessId(runtime)) return { error: `Unknown CLI: ${runtime}` };
    }
    return { config };
  } catch (err) { return { error: err.message }; }
}

function createSchedule(spec) {
  const name = typeof spec?.name === 'string' ? spec.name.trim() : '';
  if (!name) return { error: 'Give the task a name' };
  const prompt = typeof spec?.prompt === 'string' ? spec.prompt.trim() : '';
  if (!prompt) return { error: 'The task needs a prompt' };
  const place = normalizeSchedulePlace(spec || {});
  if (place.error) return { error: place.error };
  const timing = normalizeScheduleTiming(spec || {});
  if (timing.error) return { error: timing.error };
  const cli = normalizeTrackCli(spec.cli);
  if (cli.error) return { error: cli.error };
  const config = normalizeScheduleConfig(spec.sessionConfig === undefined ? {} : spec.sessionConfig);
  if (config.error) return config;
  const row = {
    id: crypto.randomUUID(), name, ...place, prompt, ...timing.timing, cli: cli.cli,
    sessionConfig: config.config,
    enabled: spec.enabled !== false, catchUp: !!spec.catchUp,
    sourceFile: typeof spec.sourceFile === 'string' ? spec.sourceFile : null,
    created: new Date().toISOString(),
  };
  db.insertSchedule(row);
  if (row.projectId) db.updateProject(row.projectId, { modified: row.created });
  notifyRendererProjectsChanged();
  return { ok: true, schedule: scheduleNode(db.getSchedule(row.id)) };
}

function updateSchedule(id, patch) {
  const row = db.getSchedule(id);
  if (!row) return { error: 'Schedule not found' };
  const clean = {};
  if (patch?.sessionConfig !== undefined) {
    const config = normalizeScheduleConfig(patch.sessionConfig);
    if (config.error) return config;
    clean.sessionConfig = config.config;
  }
  if (typeof patch?.name === 'string') {
    const name = patch.name.trim();
    if (!name) return { error: 'Give the task a name' };
    clean.name = name;
  }
  if (typeof patch?.prompt === 'string') {
    const prompt = patch.prompt.trim();
    if (!prompt) return { error: 'The task needs a prompt' };
    clean.prompt = prompt;
  }
  // A schedule can move between tracks of its project, but never between a
  // project and a folder: that is a different row in a different place.
  if (patch?.trackId !== undefined) {
    if (!row.projectId) return { error: 'A folder schedule has no track' };
    const trackId = patch.trackId || null;
    if (trackId) {
      const track = db.getTrack(trackId);
      if (!track || track.projectId !== row.projectId) return { error: 'Track not found in that project' };
    }
    clean.trackId = trackId;
  }
  if (SCHEDULE_TIMING_KEYS.some(k => patch?.[k] !== undefined)) {
    const timing = normalizeScheduleTiming(patch, row);
    if (timing.error) return { error: timing.error };
    Object.assign(clean, timing.timing);
  }
  if (patch?.cli !== undefined) {
    const cli = normalizeTrackCli(patch.cli);
    if (cli.error) return { error: cli.error };
    clean.cli = cli.cli;
  }
  if (patch?.enabled !== undefined) clean.enabled = !!patch.enabled;
  if (patch?.catchUp !== undefined) clean.catchUp = !!patch.catchUp;
  if (!Object.keys(clean).length) return { ok: true, schedule: scheduleNode(row) };
  db.updateSchedule(id, clean);
  if (row.projectId) db.updateProject(row.projectId, { modified: new Date().toISOString() });
  notifyRendererProjectsChanged();
  return { ok: true, schedule: scheduleNode(db.getSchedule(id)) };
}

function deleteSchedule(id) {
  const row = db.getSchedule(id);
  if (!row) return { error: 'Schedule not found' };
  db.deleteSchedule(id);
  if (row.projectId) db.updateProject(row.projectId, { modified: new Date().toISOString() });
  notifyRendererProjectsChanged();
  return { ok: true };
}

/**
 * Why a schedule is not firing right now, in words, or null when it would.
 * Pausing is derived: a done project or track pauses its schedules and
 * reopening resumes them, with nothing stored.
 */
function schedulePausedReason(row) {
  if (!row.enabled) return 'off';
  if (!row.projectId) return null;
  const project = db.getProject(row.projectId);
  if (!project) return 'project missing';
  if (project.status === 'done') return 'project done';
  if (row.trackId) {
    const track = db.getTrack(row.trackId);
    if (track && track.status === 'done') return 'track done';
  }
  return null;
}

/**
 * Everything the renderer needs to start the session for a schedule, resolved
 * now rather than stored: a project schedule runs where its track's sessions
 * start, so moving the track moves it. { schedule, target, runtime } or
 * { error }.
 */
function resolveScheduleLaunch(id) {
  const row = db.getSchedule(id);
  if (!row) return { error: 'Schedule not found' };
  const context = resolveScheduleContext(row);
  if (context.error) return context;
  if (!isDirectory(context.target.projectPath)) return { error: `Not a directory: ${context.target.projectPath}` };
  return { schedule: scheduleNode(row), ...context };
}

// Shared by the dialog's preview and the actual launch. Defaults are resolved
// from the current track/project folder, never copied into the schedule row.
function resolveScheduleContext(row) {
  let target;
  let runtime = row.cli || null;
  if (row.projectId) {
    const project = db.getProject(row.projectId);
    if (!project) return { error: 'Project not found' };
    const track = row.trackId ? db.getTrack(row.trackId) : null;
    if (row.trackId && (!track || track.projectId !== project.id)) return { error: 'Track not found in that project' };
    target = {
      projectPath: track?.cwd || project.defaultCwd || project.root,
      projectId: project.id,
      trackId: track ? track.id : null,
      projectName: project.name,
    };
    if (!runtime && track?.cli) runtime = track.cli;
  } else {
    if (typeof row.cwd !== 'string' || !path.isAbsolute(row.cwd)) return { error: 'A folder schedule needs a folder' };
    target = { projectPath: row.cwd, projectId: null, trackId: null, projectName: null };
  }
  return { target, runtime: runtime || 'claude' };
}

/**
 * The schedules that should fire in the minute containing `now`. `isBusy`
 * says whether a session id is still working (the CLI busy, not merely the
 * terminal open): a schedule whose last run has not finished is skipped
 * rather than doubled up.
 */
function dueSchedules(now, isBusy = () => false) {
  const out = [];
  for (const row of db.listSchedules()) {
    if (schedulePausedReason(row)) continue;
    if (!scheduleTime.dueThisMinute(row, now)) continue;
    if (row.lastSessionId && isBusy(row.lastSessionId)) {
      log.info?.(`[schedule] Skipping ${row.name} — previous run still working`);
      continue;
    }
    out.push(row.id);
  }
  return out;
}

/** Schedules that asked to catch up and were due while the app was closed. */
function missedSchedules(now, isBusy = () => false) {
  const out = [];
  for (const row of db.listSchedules()) {
    if (schedulePausedReason(row)) continue;
    if (!scheduleTime.missedRun(row, now.getTime())) continue;
    if (row.lastSessionId && isBusy(row.lastSessionId)) continue;
    out.push(row.id);
  }
  return out;
}

/** Called from open-terminal when the launch options name a schedule. */
function recordScheduleRun(scheduleId, sessionId) {
  if (!scheduleId || !db.getSchedule(scheduleId)) return false;
  db.recordScheduleRun(scheduleId, sessionId, new Date().toISOString());
  notifyRendererProjectsChanged();
  return true;
}

/** Preserve the old runner's options without inheriting new folder defaults. */
function legacyScheduleConfig(cli = {}) {
  return sessionConfig.normalizeByCli({ claude: {
    permissionMode: cli['permission-mode'] === 'default' ? null : cli['permission-mode'] || 'acceptEdits',
    allowedTools: cli['allowed-tools'] || 'Bash,Read,Write,Edit,Glob,Grep,WebFetch,WebSearch',
    appendSystemPrompt: cli['append-system-prompt'] || '',
    addDirs: cli['add-dirs'] || '',
    dangerouslySkipPermissions: false,
    worktree: false, worktreeName: '', chrome: false, mcpEmulation: false,
    preLaunchCmd: '', customArgs: '',
    // The old runner passed --model. Effort did not exist, so it is pinned
    // unset rather than picking up a folder default the old run never had.
    model: cli.model || '',
    effort: '',
    // Budget is deliberately omitted from legacy migration.
  } });
}

/**
 * Import each old file-based schedule once. Each schedule-*.md becomes
 * a folder schedule on the folder it sits in. The file stays the source of
 * truth: the prompt tells the CLI to read it. Returns how many were imported.
 */
function importLegacySchedules(scanned) {
  // The old global completion flag could represent an empty or partial scan.
  // Only individual files committed to the import ledger count as finished.
  // Ledger entries outlive deleted schedules so retries cannot resurrect them.
  const existing = new Set(db.getImportedScheduleFiles());
  let count = 0;
  for (const s of scanned || []) {
    if (!s.filePath || existing.has(s.filePath)) continue;
    if (!isDirectory(s.projectPath)) continue;
    let config;
    try {
      config = legacyScheduleConfig(s.cli);
    } catch (err) {
      // An invalid file must not prevent other imports or mark itself complete.
      log.error?.(`[schedule] Failed to import ${s.filePath}: ${err.message}`);
      continue;
    }
    const preset = scheduleTime.presetFromCron(s.cron);
    const timing = preset
      ? { every: preset.every, atHour: preset.atHour ?? null, atMinute: preset.atMinute ?? null, weekday: preset.weekday ?? null, cron: null }
      : { every: 'cron', atHour: null, atMinute: null, weekday: null, cron: String(s.cron).trim() };
    const imported = db.importLegacySchedule({
      id: crypto.randomUUID(),
      name: s.name || path.basename(s.filePath, '.md').replace(/^schedule-/, ''),
      projectId: null, trackId: null, cwd: s.projectPath,
      prompt: `Run the scheduled task defined in ${s.filePath}. Read that file and follow its instructions.`,
      ...timing,
      cli: 'claude', sessionConfig: config, enabled: s.enabled !== false, catchUp: false,
      sourceFile: s.filePath,
      created: new Date().toISOString(),
    });
    existing.add(s.filePath);
    if (imported) count++;
  }
  if (count) notifyRendererProjectsChanged();
  return count;
}

// --- Session assignment ---

/** Explicitly file a session. projectId null clears both ids. */
function assignSession(sessionId, projectId, trackId) {
  if (!sessionId) return { error: 'Session id is required' };
  if (!projectId) {
    db.setSessionAssignment(sessionId, null, null);
    notifyRendererProjectsChanged();
    return { ok: true };
  }
  if (!db.getProject(projectId)) return { error: 'Project not found' };
  let cleanTrack = null;
  if (trackId) {
    const track = db.getTrack(trackId);
    if (!track || track.projectId !== projectId) return { error: 'Track not found in that project' };
    cleanTrack = trackId;
  }
  db.setSessionAssignment(sessionId, projectId, cleanTrack);
  notifyRendererProjectsChanged();
  return { ok: true };
}

/**
 * Called from open-terminal for a brand-new session whose launch options carry
 * a projectId. Returns the assignment that was recorded, or null.
 */
function recordLaunchAssignment(sessionId, options) {
  const projectId = options?.projectId;
  if (!projectId || !db.getProject(projectId)) return null;
  let trackId = options?.trackId || null;
  if (trackId) {
    const track = db.getTrack(trackId);
    if (!track || track.projectId !== projectId) trackId = null;
  }
  db.setSessionAssignment(sessionId, projectId, trackId);
  return { projectId, trackId };
}

/**
 * Called from open-terminal for a brand-new session that a session launched
 * (the options' `launch`, set only by code in the main process). A squad's
 * first session has a squad but no parent, so any one value is enough.
 * Returns whether something was recorded.
 */
function recordSessionLaunch(sessionId, launch) {
  if (!sessionId) return false;
  const launchedBy = launch?.launchedBy || null;
  const squadId = launch?.squadId || null;
  const squadName = launch?.squadName || null;
  if (!launchedBy && !squadId && !squadName) return false;
  db.setSessionLaunch(sessionId, { launchedBy, squadId, squadName });
  return true;
}

// --- The tree ---

/** The project whose root contains cwd, or null. Explicit filing beats this. */
function projectForCwd(cwd, projectRows) {
  if (!cwd) return null;
  const real = realOrResolved(cwd);
  const rows = projectRows || db.listProjects();
  for (const row of rows) {
    if (isInside(real, realOrResolved(row.root))) return row;
  }
  return null;
}

/**
 * Every project with its folders, tracks and sessions. Sessions come from the
 * same buildProjectsFromCache() the Sessions tab uses, so a row here is the
 * exact object the sidebar already knows how to render.
 */
function buildProjectTree(showArchived) {
  const projectRows = db.listProjects();
  if (!projectRows.length) return { projects: [] };

  const folderRows = db.listAllProjectFolders();
  const trackRows = db.listAllTracks();
  const scheduleRows = db.listSchedules();
  const byId = new Map();
  for (const row of projectRows) {
    byId.set(row.id, projectNode(
      row,
      folderRows.filter(f => f.projectId === row.id),
      trackRows.filter(t => t.projectId === row.id),
      scheduleRows.filter(t => t.projectId === row.id)
    ));
  }
  const rootsById = new Map(projectRows.map(r => [r.id, realOrResolved(r.root)]));
  const cwdCache = new Map();
  const projectIdForCwd = (cwd) => {
    if (!cwd) return null;
    if (cwdCache.has(cwd)) return cwdCache.get(cwd);
    const real = realOrResolved(cwd);
    let found = null;
    for (const [id, root] of rootsById) {
      if (isInside(real, root)) { found = id; break; }
    }
    cwdCache.set(cwd, found);
    return found;
  };

  const folders = buildProjectsFromCache(showArchived) || [];
  for (const folder of folders) {
    for (const session of folder.sessions || []) {
      let pid = session.projectId && byId.has(session.projectId) ? session.projectId : null;
      if (!pid) pid = projectIdForCwd(session.projectPath);
      if (!pid) continue;
      const node = byId.get(pid);
      const track = session.trackId ? node.tracks.find(t => t.id === session.trackId) : null;
      (track ? track.sessions : node.sessions).push(session);
    }
  }

  const byModified = (a, b) => new Date(b.modified || 0) - new Date(a.modified || 0);
  const projects = [];
  for (const node of byId.values()) {
    node.sessions.sort(byModified);
    let latest = null;
    let count = node.sessions.length;
    for (const s of node.sessions) if (!latest || s.modified > latest) latest = s.modified;
    for (const track of node.tracks) {
      track.sessions.sort(byModified);
      count += track.sessions.length;
      for (const s of track.sessions) if (!latest || s.modified > latest) latest = s.modified;
    }
    node.lastActivity = latest;
    node.sessionCount = count;
    projects.push(node);
  }

  projects.sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    const aKey = a.status === 'active' ? (a.lastActivity || a.modified) : a.modified;
    const bKey = b.status === 'active' ? (b.lastActivity || b.modified) : b.modified;
    return new Date(bKey || 0) - new Date(aKey || 0);
  });

  return { projects };
}

// --- Plan tracker and todos ---
//
// plan-tracker.md and todos.md are parsed with public/plan-parser.js, the same
// code the page uses. Ticks are written line by line so the rest of the file
// stays as the agent wrote it. A watcher on each project folder notices ticks
// made by a session and records which session did them (plan_links), which is
// how a phase shows the sessions that worked on it.

const TRACKER_FILE = 'plan-tracker.md';
const TODOS_FILE = 'todos.md';
const PLAN_FILE_BY_KIND = { plan: TRACKER_FILE, todos: TODOS_FILE };

function readTextOrEmpty(filePath) {
  try { return fs.readFileSync(filePath, 'utf8'); } catch { return ''; }
}

function hasBody(content) {
  return String(content || '').replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)
    .some(line => line.trim() && !/^#\s/.test(line.trim()));
}

/** Everything the Plan tab shows: parsed tracker and todos, which files exist, and the session links. */
function readProjectPlan(projectId) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const planPath = path.join(project.root, 'plan.md');
  const trackerPath = path.join(project.root, TRACKER_FILE);
  const todosPath = path.join(project.root, TODOS_FILE);
  const trackerText = readTextOrEmpty(trackerPath);
  const todosText = readTextOrEmpty(todosPath);
  return {
    ok: true,
    plan: planParser.parsePlan(trackerText),
    todos: planParser.parseTodos(todosText),
    links: db.listPlanLinks(projectId),
    planPath, trackerPath, todosPath,
    hasPlan: hasBody(readTextOrEmpty(planPath)),
    hasTracker: fs.existsSync(trackerPath),
    hasTodos: fs.existsSync(todosPath),
  };
}

/** Tick or untick one line of the tracker ('plan') or the todos ('todos'). */
function setPlanItem(projectId, kind, lineNo, done) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const name = PLAN_FILE_BY_KIND[kind];
  if (!name) return { error: `Unknown file: ${kind}` };
  const filePath = path.join(project.root, name);
  if (!fs.existsSync(filePath)) return { error: `${name} does not exist yet` };
  const result = planParser.toggleLine(fs.readFileSync(filePath, 'utf8'), Number(lineNo), !!done);
  if (!result.ok) return { error: 'That line is not a checkbox' };
  fs.writeFileSync(filePath, result.content, 'utf8');
  // The page did this, not a session: the watcher must not link it.
  planWatchers.get(projectId)?.snapshots.set(name, result.content);
  return { ok: true, text: result.text };
}

/** Rewrite the text of one checkbox line of the tracker ('plan') or the todos ('todos'). */
function editPlanItem(projectId, kind, lineNo, text) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const name = PLAN_FILE_BY_KIND[kind];
  if (!name) return { error: `Unknown file: ${kind}` };
  const filePath = path.join(project.root, name);
  if (!fs.existsSync(filePath)) return { error: `${name} does not exist yet` };
  if (!String(text || '').trim()) return { error: 'Nothing to save' };
  const result = planParser.setLineText(fs.readFileSync(filePath, 'utf8'), Number(lineNo), text);
  if (!result.ok) return { error: 'That line is not a checkbox' };
  fs.writeFileSync(filePath, result.content, 'utf8');
  planWatchers.get(projectId)?.snapshots.set(name, result.content);
  return { ok: true, text: result.text, previous: result.previous };
}

/** Append "- [ ] text" to the todos (or the tracker), creating the file when missing. */
function appendPlanItem(projectId, kind, text) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const name = PLAN_FILE_BY_KIND[kind];
  if (!name) return { error: `Unknown file: ${kind}` };
  const clean = String(text || '').trim();
  if (!clean) return { error: 'Nothing to add' };
  const filePath = path.join(project.root, name);
  const heading = `${project.name} ${kind === 'plan' ? 'plan tracker' : 'todos'}`;
  const content = planParser.appendItem(readTextOrEmpty(filePath), clean, heading);
  fs.writeFileSync(filePath, content, 'utf8');
  planWatchers.get(projectId)?.snapshots.set(name, content);
  return { ok: true };
}

/** Remember which session started or finished an item. */
function recordPlanLink(projectId, kind, itemText, sessionId, linkKind) {
  if (!db.getProject(projectId) || !itemText || !sessionId) return false;
  db.insertPlanLink({ projectId, file: kind === 'todos' ? 'todos' : 'plan', itemText: String(itemText), sessionId, kind: linkKind, at: new Date().toISOString() });
  return true;
}

/**
 * Copy a plan-mode plan from ~/.claude/plans into the project as plan.md.
 * The tracker is left for a session to derive; the page says so.
 */
function adoptPlan(projectId, filename, { replace = false } = {}) {
  const project = db.getProject(projectId);
  if (!project) return { error: 'Project not found' };
  const source = path.join(plansDir, path.basename(String(filename || '')));
  if (!fs.existsSync(source)) return { error: 'That plan file no longer exists' };
  const target = path.join(project.root, 'plan.md');
  if (!replace && hasBody(readTextOrEmpty(target))) {
    return { error: 'plan.md already has content', exists: true };
  }
  try { fs.copyFileSync(source, target); } catch (err) { return { error: err.message }; }
  notifyRendererProjectsChanged();
  return { ok: true, planPath: target };
}

// The watcher: one fs.watch per project folder, looking only at the two
// checklist files and the note. When a tick appears that the page did not make,
// the most recently started running session of that project gets the credit.
// A change of the note only tells the page whether it has text.
const planWatchers = new Map(); // projectId → { watcher, snapshots: Map<name, content> }
let planCtx = null;             // { activeSessions, send }

function initPlanWatch(ctx) {
  planCtx = ctx;
  refreshPlanWatchers();
}

function refreshPlanWatchers() {
  if (!planCtx) return;
  const rows = db.listProjects();
  const live = new Set(rows.map(r => r.id));
  for (const [id, entry] of planWatchers) {
    if (live.has(id)) continue;
    try { entry.watcher.close(); } catch {}
    planWatchers.delete(id);
  }
  for (const row of rows) {
    if (planWatchers.has(row.id) || !isDirectory(row.root)) continue;
    startPlanWatcher(row);
  }
}

function startPlanWatcher(row) {
  const snapshots = new Map();
  for (const name of [TRACKER_FILE, TODOS_FILE]) snapshots.set(name, readTextOrEmpty(path.join(row.root, name)));
  const pending = new Set();
  let timer = null;
  let watcher;
  try {
    watcher = fs.watch(row.root, (_event, filename) => {
      const name = String(filename || '');
      if (name !== TRACKER_FILE && name !== TODOS_FILE && name !== NOTE_FILE) return;
      pending.add(name);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const names = [...pending];
        pending.clear();
        for (const n of names) {
          try {
            if (n === NOTE_FILE) planCtx?.send?.('project-note-changed', row.id, hasNote(row.root));
            else onPlanFileChanged(row.id, n);
          } catch (err) { log.error?.('[projects] plan watch failed', err); }
        }
      }, 300);
    });
  } catch (err) {
    log.error?.(`[projects] could not watch ${row.root}`, err);
    return;
  }
  watcher.on('error', (err) => log.error?.(`[projects] watcher error for ${row.root}`, err));
  planWatchers.set(row.id, { watcher, snapshots });
}

/** The running session of a project that most recently started, or null. */
function runningProjectSession(projectId) {
  let best = null;
  for (const [id, session] of planCtx.activeSessions || []) {
    if (session.exited || session.isPlainTerminal || session.projectId !== projectId) continue;
    const at = session._openedAt || 0;
    if (!best || at > best.at) best = { id: session.realSessionId || id, at };
  }
  return best ? best.id : null;
}

function onPlanFileChanged(projectId, name) {
  const project = db.getProject(projectId);
  const entry = planWatchers.get(projectId);
  if (!project || !entry) return;
  const next = readTextOrEmpty(path.join(project.root, name));
  const prev = entry.snapshots.get(name) || '';
  entry.snapshots.set(name, next);
  if (next === prev) return;
  const before = planParser.tickedTexts(prev);
  const newly = [...planParser.tickedTexts(next)].filter(text => !before.has(text));
  if (newly.length) {
    const sessionId = runningProjectSession(projectId);
    if (sessionId) {
      for (const text of newly) recordPlanLink(projectId, name === TRACKER_FILE ? 'plan' : 'todos', text, sessionId, 'ticked');
    }
  }
  planCtx.send?.('project-plan-changed', projectId);
}

function stopPlanWatchers() {
  for (const entry of planWatchers.values()) { try { entry.watcher.close(); } catch {} }
  planWatchers.clear();
  // Until initPlanWatch is called again, creating a project starts no watcher
  // (a stray fs.watch keeps a process alive).
  planCtx = null;
}

// --- Live git state of attached folders ---
// A worktree's branch is stored when it is attached, but an in-place folder is
// on whatever its owner has checked out right now, so the renderer asks for
// this and shows it beside the folder. Cached per path so a page that
// re-renders often does not shell out to git each time.
const GIT_STATUS_TTL_MS = 30 * 1000;
const gitStatusCache = new Map(); // folder path → { at, status }

/** { git: false } | { git: true, branch, dirty, ahead, behind } for one folder, cached briefly. */
async function folderGitInfo(folderPath, { force = false } = {}) {
  const cached = gitStatusCache.get(folderPath);
  if (!force && cached && Date.now() - cached.at < GIT_STATUS_TTL_MS) return cached.status;
  let status = { git: false };
  try {
    if (await git.isGitRepo(folderPath)) status = { git: true, ...(await git.status(folderPath)) };
  } catch (err) {
    log.info('[projects] git status failed for', folderPath, err.message);
  }
  gitStatusCache.set(folderPath, { at: Date.now(), status });
  return status;
}

/** { ok, byPath: { [folderPath]: folderGitInfo(folderPath) } } for every folder of a project. */
async function folderGitStatus(projectId, { force = false } = {}) {
  if (!db.getProject(projectId)) throw new Error('Project not found');
  const byPath = {};
  await Promise.all(db.listProjectFolders(projectId).map(async (folder) => {
    byPath[folder.path] = await folderGitInfo(folder.path, { force });
  }));
  return { ok: true, byPath };
}

/** Detailed, read-only Git information for the repositories attached to a project. */
async function projectGitInfo(projectId) {
  if (!db.getProject(projectId)) throw new Error('Project not found');
  const folders = db.listProjectFolders(projectId);
  const repositories = await Promise.all(folders.map(async (folder) => ({
    path: folder.path,
    mode: folder.mode || 'in-place',
    sourcePath: folder.sourcePath || null,
    ...(await git.snapshot(folder.path)),
  })));
  return { ok: true, repositories };
}

/**
 * Diff one changed file, restricted to a folder already attached to the
 * project: against HEAD, or one side ('unstaged' / 'staged') to stage from.
 */
async function projectGitDiff(projectId, folderPath, filePath, side) {
  if (!db.getProject(projectId)) throw new Error('Project not found');
  const folder = db.listProjectFolders(projectId).find(item => item.path === folderPath);
  if (!folder) throw new Error('Repository is not attached to this project');
  if (side === 'unstaged' || side === 'staged') {
    const { change, ...diff } = await git.sideDiff(folder.path, filePath, side);
    return { ok: true, ...diff };
  }
  return { ok: true, ...(await git.fileDiff(folder.path, filePath)) };
}

/** Stage or unstage whole files of an attached repository (`paths` null: every change). */
async function stageProjectGitFiles(projectId, folderPath, paths, stage) {
  const folder = requireAttachedFolder(projectId, folderPath);
  await git.stageFiles(folder.path, paths, !!stage);
  return { ok: true };
}

/** A commit message for what is staged in an attached repository (commit-message.js: rules, no AI). */
async function projectGitCommitMessage(projectId, folderPath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  const result = commitMessage.generateCommitMessage(await gitActions.readStagedChanges(folder.path));
  return result ? { ok: true, empty: false, ...result } : { ok: true, empty: true };
}

/** Stage (side 'unstaged') or unstage (side 'staged') the picked lines of a file's diff. */
async function stageProjectGitLines(projectId, folderPath, filePath, side, diffId, lines) {
  const folder = requireAttachedFolder(projectId, folderPath);
  try {
    return { ok: true, ...(await git.stageLines(folder.path, filePath, side, diffId, lines)) };
  } catch (err) {
    if (err.code === 'STALE') return { ok: false, code: 'STALE', error: err.message };
    throw err;
  }
}

/** Discard the working-tree changes of files and folders (paths null: all); untracked files go to `trash`. */
async function discardProjectGitFiles(projectId, folderPath, paths, { trash } = {}) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return { ok: true, ...(await git.discardFiles(folder.path, paths, { trash })) };
}

/** Add files and folders to the repository's .gitignore; with `untrack`, take what is tracked out of Git too. */
async function ignoreProjectGitPaths(projectId, folderPath, paths, untrack) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return { ok: true, ...(await git.ignorePaths(folder.path, paths, { untrack: !!untrack })) };
}

/** A changed file's text to edit from the Git tab, with its version and the staged copy it is compared with. */
async function readProjectGitEditFile(projectId, folderPath, filePath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return { ok: true, ...(await git.readEditableFile(folder.path, filePath)) };
}

/** Save a file edited from the Git tab to the working tree; CHANGED when it changed on disk since `version`. */
async function saveProjectGitEditFile(projectId, folderPath, filePath, content, version) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return git.saveEditedFile(folder.path, filePath, content, version || null);
}

// --- Git Graph tab: mutating + extended read operations ---
// Every function below re-checks the exact same attached-folder boundary as
// projectGitDiff above before doing anything with folderPath — a folderPath
// argument from the renderer is only ever used once it exactly matches a
// path db.listProjectFolders(projectId) itself returned. Business logic
// (payload assembly, action dispatch, config persistence) all lives one
// layer down in git-graph-service.js; this section stays a thin boundary.

/** Throws the same way projectGitDiff does when folderPath is not attached to projectId. */
function requireAttachedFolder(projectId, folderPath) {
  if (!db.getProject(projectId)) throw new Error('Project not found');
  const folder = db.listProjectFolders(projectId).find(item => item.path === folderPath);
  if (!folder) throw new Error('Repository is not attached to this project');
  return folder;
}

/** Commits+refs+stashes+uncommitted for the Git Graph tab, paged. */
async function projectGitGraph(projectId, folderPath, opts) {
  const folder = requireAttachedFolder(projectId, folderPath);
  gitGraphService.ensureRepoWatch(folder.path).catch(() => {});
  return gitGraphService.getProjectGitGraph(folder.path, opts || {});
}

/** Lazily-loaded full detail (body, signature, file list) for one commit. */
async function projectGitGraphCommitDetail(projectId, folderPath, hash) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphCommitDetail(folder.path, hash);
}

/** File list for the Comparison View between two revisions (or the working tree). */
async function projectGitGraphCompareDetail(projectId, folderPath, fromHash, toHash) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphCompareDetail(folder.path, fromHash, toHash);
}

async function projectGitGraphFileAtRevision(projectId, folderPath, rev, filePath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphFileAtRevision(folder.path, rev, filePath);
}

async function projectGitGraphFileDiffBetween(projectId, folderPath, fromRev, toRevOrNull, filePath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphFileDiffBetween(folder.path, fromRev, toRevOrNull, filePath);
}

async function projectGitGraphRepoConfig(projectId, folderPath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphRepoConfig(folder.path);
}

async function setProjectGitGraphRepoConfig(projectId, folderPath, patch) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.setGitGraphRepoConfig(folder.path, patch || {});
}

async function trustProjectGitGraphRepoConfig(projectId, folderPath, trusted) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.trustGitGraphRepoConfig(folder.path, !!trusted);
}

/** Only ever called after main.js's own confirmation dialog for this exact host. */
async function setProjectGitGraphAvatarsSelfHostedGitLabHost(projectId, folderPath, host) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.setGitGraphAvatarsSelfHostedGitLabHost(folder.path, host);
}

/** Writes the repo's shareable Git Graph settings to .switchboard-git-graph.json at its root. */
async function exportProjectGitGraphRepoConfig(projectId, folderPath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.exportGitGraphRepoConfig(folder.path);
}

/** Local vs global git user.name/user.email for the User Details dialog. */
async function projectGitGraphUserDetails(projectId, folderPath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphUserDetails(folder.path);
}

async function projectGitGraphRemotes(projectId, folderPath) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphRemotes(folder.path);
}

async function projectGitGraphTagDetails(projectId, folderPath, tagName) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphTagDetails(folder.path, tagName);
}

async function projectGitGraphAvatarUrl(projectId, folderPath, email) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.getGitGraphAvatarUrl(folder.path, email);
}

/** The generic whitelisted-action dispatcher — actionId is looked up in git-actions.js's ACTIONS table. */
async function runProjectGitGraphAction(projectId, folderPath, actionId, params) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.runGitGraphAction(folder.path, actionId, params || {});
}

function cancelProjectGitGraphAction(projectId, folderPath, actionId) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return gitGraphService.cancelGitGraphAction(folder.path, actionId);
}

// --- Pull Requests tab: the same attached-folder boundary, then pull-requests.js ---

/** Every open pull request of the folder's GitHub repository, with its merge settings. */
async function projectPullRequests(projectId, folderPath, opts) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return pullRequests.listOpen(folder.path, opts || {});
}

/** One page of its closed and/or merged pull requests. */
async function projectPullRequestsPage(projectId, folderPath, opts) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return pullRequests.listPage(folder.path, opts || {});
}

/** The changed files of one pull request, each with its patch. */
async function projectPullRequestFiles(projectId, folderPath, opts) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return pullRequests.files(folder.path, opts || {});
}

/** The diff of one file GitHub gave no patch for (a pull request's or a commit's), when its text can be compared. */
async function projectPullRequestFileDiff(projectId, folderPath, opts) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return pullRequestFileDiff.textDiff(folder.path, opts || {});
}

/** Merge, convert to draft, mark ready or close: pull-requests.js allows only those. */
async function runProjectPullRequestAction(projectId, folderPath, params) {
  const folder = requireAttachedFolder(projectId, folderPath);
  return pullRequests.runAction(folder.path, params || {});
}

// What an open pull request shows, as GitHub's page does (pull-request-detail.js).
async function projectPullRequestConversation(projectId, folderPath, opts) {
  return pullRequestDetail.conversation(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectPullRequestCommits(projectId, folderPath, opts) {
  return pullRequestDetail.commits(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectPullRequestCommitFiles(projectId, folderPath, opts) {
  return pullRequestDetail.commitFiles(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectPullRequestChecks(projectId, folderPath, opts) {
  return pullRequestDetail.checks(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectPullRequestJobLog(projectId, folderPath, opts) {
  return pullRequestDetail.jobLog(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectPullRequestViewed(projectId, folderPath, opts) {
  return pullRequestDetail.viewed(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectPullRequestBranches(projectId, folderPath, opts) {
  return pullRequestDetail.branches(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectPullRequestCandidates(projectId, folderPath, opts) {
  return pullRequestDetail.candidates(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function renderProjectPullRequestMarkdown(projectId, folderPath, opts) {
  return pullRequestDetail.renderMarkdown(requireAttachedFolder(projectId, folderPath).path, opts || {});
}

/** What the list's search looks through: descriptions, comments, changed files' paths (pull-request-search.js). */
async function projectPullRequestTexts(projectId, folderPath, opts) {
  return pullRequestSearch.texts(requireAttachedFolder(projectId, folderPath).path, opts || {});
}

/** Title, description, base, comments, reviews, labels…: pull-request-edits.js allows only its own kinds. */
async function editProjectPullRequest(projectId, folderPath, params) {
  return pullRequestEdits.edit(requireAttachedFolder(projectId, folderPath).path, params || {});
}

// --- Actions tab: the same attached-folder boundary, then actions.js ---

// What GitHub's Actions tab shows (actions.js): the workflows, runs, a run, a job and its logs, workflow files.
async function projectActionsWorkflows(projectId, folderPath, opts) {
  return actions.workflows(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsRuns(projectId, folderPath, opts) {
  return actions.runs(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsRun(projectId, folderPath, opts) {
  return actions.run(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsJob(projectId, folderPath, opts) {
  return actions.job(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsStepLog(projectId, folderPath, opts) {
  return actions.stepLog(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsJobLog(projectId, folderPath, opts) {
  return actions.jobLog(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsWorkflowFile(projectId, folderPath, opts) {
  return actions.workflowFile(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsDispatchForm(projectId, folderPath, opts) {
  return actions.dispatchForm(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsRefs(projectId, folderPath, opts) {
  return actions.refs(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsCaches(projectId, folderPath, opts) {
  return actions.caches(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsRunners(projectId, folderPath, opts) {
  return actions.runners(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
async function projectActionsDeployments(projectId, folderPath, opts) {
  return actions.deployments(requireAttachedFolder(projectId, folderPath).path, opts || {});
}

/** Run, re-run, cancel, delete, enable…: actions-edits.js allows only its own kinds. */
async function editProjectActions(projectId, folderPath, params) {
  return actionsEdits.edit(requireAttachedFolder(projectId, folderPath).path, params || {});
}
/** An artifact into a folder main.js asked the user for. */
async function downloadProjectActionsArtifact(projectId, folderPath, opts) {
  return actionsEdits.downloadArtifact(requireAttachedFolder(projectId, folderPath).path, opts || {});
}
/** A job's log or a run's log archive into a file main.js asked the user for. */
async function saveProjectActionsLog(projectId, folderPath, opts) {
  return actionsEdits.saveLog(requireAttachedFolder(projectId, folderPath).path, opts || {});
}

module.exports = {
  init,
  projectsRoot, slugify, uniqueSlug, defaultBrief, managedBlock, addBriefSection, onFolderChange, onProjectCreated, onProjectDeleted,
  createProject, updateProject, setStarredOrder, setProjectIcon, projectIcon, deleteProject, attachFolder, detachFolder, requireAttachedFolder,
  folderGitStatus, folderGitInfo, projectGitInfo, projectGitDiff, stageProjectGitFiles, stageProjectGitLines, projectGitCommitMessage, discardProjectGitFiles, ignoreProjectGitPaths, readProjectGitEditFile, saveProjectGitEditFile,
  projectGitGraph, projectGitGraphCommitDetail, projectGitGraphCompareDetail,
  projectGitGraphFileAtRevision, projectGitGraphFileDiffBetween,
  projectGitGraphRepoConfig, setProjectGitGraphRepoConfig, trustProjectGitGraphRepoConfig,
  setProjectGitGraphAvatarsSelfHostedGitLabHost,
  exportProjectGitGraphRepoConfig, projectGitGraphUserDetails,
  projectGitGraphRemotes, projectGitGraphTagDetails, projectGitGraphAvatarUrl,
  runProjectGitGraphAction, cancelProjectGitGraphAction,
  projectPullRequests, projectPullRequestsPage, projectPullRequestFiles, projectPullRequestFileDiff, runProjectPullRequestAction,
  projectActionsWorkflows, projectActionsRuns, projectActionsRun, projectActionsJob, projectActionsStepLog, projectActionsJobLog,
  projectActionsWorkflowFile, projectActionsDispatchForm, projectActionsRefs,
  projectActionsCaches, projectActionsRunners, projectActionsDeployments,
  editProjectActions, downloadProjectActionsArtifact, saveProjectActionsLog,
  projectPullRequestConversation, projectPullRequestCommits, projectPullRequestCommitFiles, projectPullRequestChecks,
  projectPullRequestJobLog, projectPullRequestViewed, projectPullRequestBranches, projectPullRequestCandidates, renderProjectPullRequestMarkdown,
  projectPullRequestTexts,
  editProjectPullRequest,
  syncProjectBrief, syncAllProjectBriefs, saveBrief, createProjectFile, addProjectFiles, addProjectFileBytes, listAddedFiles, listRecentProjectFiles,
  launchContext, mergeAddDirs, worktreeParentFor,
  envFilesFor, envFilesState, createEnvFile, excludeEnvFile, ensureProjectEnvFile, ENV_FILE_NAME,
  PROJECT_FILES, ADDED_FILES_DIR,
  readProjectPlan, setPlanItem, appendPlanItem, recordPlanLink, adoptPlan,
  initPlanWatch, refreshPlanWatchers, stopPlanWatchers,
  listTemplates, templatesRoot, renderTemplateText, editPlanItem,
  listEnvFiles, defaultEnvSelection, copyEnvFiles,
  registerWorktreeFolder, moveFolderPath, realOrResolved, isInside,
  createTrack, updateTrack, deleteTrack,
  listSchedules, createSchedule, updateSchedule, deleteSchedule, resolveScheduleLaunch, resolveScheduleContext,
  dueSchedules, missedSchedules, recordScheduleRun, importLegacySchedules, schedulePausedReason,
  assignSession, recordLaunchAssignment, recordSessionLaunch,
  projectForCwd, buildProjectTree,
};
