// Command rules adapted from mrfoxes/crew (share/forbid and lib/gate.sh).
/*
MIT License

Copyright (c) 2026 Andrea Volpi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

const DEFAULT_RULES = String.raw`# One regular expression per line. Prefix an exception with !.
!cargo +fmt( +[^ ;&|]+)* +--check
!black +[^;&|]*--(check|diff)
!ruff +format +[^;&|]*--(check|diff)
!git +(checkout +-[bB]|switch +(-c|--create)) +[^ ;&|]+

# Commands that touch what is not yours in a shared working tree.
git +add +(.* )?(-[a-zA-Z]*[Au][a-zA-Z]*|--all|--update|\.)( |$)
git +commit +(.* )?-[a-zA-Z]*a[a-zA-Z]*( |$)
git +commit +(.* )?--(all|amend)( |$)
git +(stash|restore|clean|rebase|pull|merge|checkout|switch|cherry-pick|am)( |$)
git +reset
git +branch +(.* )?(-[a-zA-Z]*[Df][a-zA-Z]*|--force)( |$)
git +worktree +remove( |$)

# A formatter over the tree (., a directory, a glob, ./...) rewrites files
# that are not yours; over your own files it is fine.
cargo +fmt
(^|[ ;&|(])go +fmt( |$)
gofmt +(.* )?-[a-zA-Z]*w[a-zA-Z]*( +[^ ;&|]+)* +(\.|[^ ;&|]*\*[^ ;&|]*|[^ ;&|]*(/|\.\.\.))( |$)
prettier +(.* )?(-w|--write)( +[^ ;&|]+)* +(\.|[^ ;&|]*\*[^ ;&|]*|[^ ;&|]*(/|\.\.\.))( |$)
(^|[ ;&|(])black( +[^ ;&|]+)* +(\.|[^ ;&|]*\*[^ ;&|]*|[^ ;&|]*(/|\.\.\.))( |$)
ruff +format( +[^ ;&|]+)* +(\.|[^ ;&|]*\*[^ ;&|]*|[^ ;&|]*(/|\.\.\.))( |$)
ruff +format *([;&|]|$)

# History that cannot be taken back.
git +push +(.* )?(-[a-zA-Z]*f[a-zA-Z]*|--force[^ ]*|--mirror)( |$)
git +push +(.* )?\+[^ ]+
git +push +(.* )?(-d|--delete) +(main|master)( |$)
git +push +(.* )?:(main|master)( |$)
git +(filter-branch|filter-repo)( |$)

# Another agent's processes, the machine, and deletions.
(^|[ ;&|(])(kill|pkill|killall)
(^|[ ;&|(])sudo
rm +(.* )?(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)( |$)
find +(.* )?-delete( |$)
`;

/** An expression, or null for one that does not compile. */
function compiled(source, flags) {
  try { return new RegExp(source, flags); } catch { return null; }
}

// A line that does not compile is left out: one mistake must not hold every
// command. The settings refuse such a line (settings-model.js); one saved
// before they did may still be in the file.
function parseRules(text) {
  const rules = [];
  const exceptions = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const isException = line.startsWith('!');
    const rule = isException ? compiled(line.slice(1), 'g') : compiled(line);
    if (rule) (isException ? exceptions : rules).push(rule);
  }
  return { rules, exceptions };
}

const gitWrapper = /(^|[ ;&|(])(?:env|command|nice|time)(?: +(?:-n +[0-9]+|[A-Za-z_][A-Za-z_0-9]*=[^ ]*))* +git( |$)/g;
const gitOptionValue = /git +(?:-[Cc] +|--(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env)(?: +|=))(?:'[^']*'|"[^"]*"|[^ ]+)/g;
const gitFlag = /git +(?:--no-pager|--paginate|-p|-P|--bare|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-advice)( |$)/g;

function forbiddenBy(command, { rules, exceptions }) {
  let previous;
  do {
    previous = command;
    command = command.replace(gitWrapper, '$1git ').replace(gitOptionValue, 'git').replace(gitFlag, 'git ');
  } while (previous !== command);
  for (const exception of exceptions) command = command.replace(exception, '');
  const match = rules.find(rule => rule.test(command));
  return match ? match.source : null;
}

module.exports = { DEFAULT_RULES, parseRules, forbiddenBy };
