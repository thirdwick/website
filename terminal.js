(() => {
  const output = document.querySelector('#terminal-output');
  const form = document.querySelector('#terminal-form');
  const input = document.querySelector('#terminal-input');
  const cursor = document.querySelector('.terminal-cursor');
  const submitButton = form.querySelector('button');
  const pathLabel = document.querySelector('#terminal-path');
  const commands = ['help', 'whoami', 'pwd', 'ls', 'cd', 'cat', 'clear'];
  const username = 'user';
  const projectDirectory = 'projects';
  const contentsCache = new Map();
  const unavailableRepositories = new Set();
  const projects = new Map();
  const commandHistory = [];
  let historyIndex = 0;
  let historyDraft = '';
  let completionPending = false;
  let currentPath = [projectDirectory];

  function slugify(value) {
    return value
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
  }

  document.querySelectorAll('#project-card-grid .idea-card').forEach((card) => {
    const link = card.querySelector('.card-repo-link');
    const title = card.querySelector('h3')?.textContent.trim();
    if (!link || !title) return;

    const repoUrl = new URL(link.href);
    const [owner, repo] = repoUrl.pathname.split('/').filter(Boolean);
    const folder = slugify(title);
    if (repoUrl.hostname !== 'github.com' || !owner || !repo || !folder) return;

    projects.set(folder, {
      folder,
      title,
      owner,
      repo,
      githubUrl: repoUrl.href,
      apiUrl: `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents`
    });
  });

  function displayPath(path) {
    return path.length ? `~/${path.join('/')}` : '~';
  }

  function updatePathLabel() {
    pathLabel.textContent = `${username}@thirdwick.com: ${displayPath(currentPath)}`;
  }

  function updateCursorPosition() {
    const cursorIndex = document.activeElement === input
      ? input.selectionEnd ?? input.value.length
      : input.value.length;
    cursor.textContent = input.value.slice(0, cursorIndex);
    cursor.style.left = `${-input.scrollLeft}px`;
  }

  function appendNode(node) {
    output.append(node);
    while (output.children.length > 120) {
      output.firstElementChild.remove();
    }
    output.scrollTop = output.scrollHeight;
  }

  function appendLine(text, className = 'terminal-comment') {
    const line = document.createElement('p');
    line.className = className;
    line.textContent = text;
    appendNode(line);
  }

  function appendCommand(command) {
    const line = document.createElement('p');
    const prompt = document.createElement('span');
    const text = document.createElement('span');
    prompt.className = 'prompt-symbol';
    prompt.textContent = '$';
    text.className = 'code-keyword';
    text.textContent = command;
    line.append(prompt, document.createTextNode(' '), text);
    appendNode(line);
  }

  function appendEntries(entries) {
    if (!entries.length) {
      appendLine('(empty directory)');
      return;
    }

    const line = document.createElement('p');
    line.className = 'terminal-listing';
    entries.forEach((entry) => {
      const name = document.createElement('span');
      const isDirectory = entry.type === 'dir';
      name.className = isDirectory ? 'terminal-entry-directory' : 'terminal-entry-file';
      name.textContent = `${entry.name}${isDirectory ? '/' : ''}`;
      line.append(name);
    });
    appendNode(line);
  }

  function tokenize(command) {
    const tokens = [];
    const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let match;
    while ((match = pattern.exec(command)) !== null) {
      tokens.push(match[1] ?? match[2] ?? match[3]);
    }
    return tokens;
  }

  function resolvePath(target, base = currentPath) {
    const normalized = target.replace(/\\/g, '/');
    const isHomePath = normalized === '~' || normalized.startsWith('~/');
    const isAbsolutePath = isHomePath || normalized.startsWith('/');
    const path = isAbsolutePath ? [] : [...base];
    const relative = isHomePath
      ? normalized.slice(2)
      : normalized.startsWith('/')
        ? normalized.replace(/^\/+/, '')
        : normalized;

    relative.split('/').filter(Boolean).forEach((segment) => {
      if (segment === '.') return;
      if (segment === '..') {
        path.pop();
        return;
      }
      path.push(segment);
    });

    return path;
  }

  async function fetchContents(project, repositoryPath = '') {
    if (unavailableRepositories.has(project.folder)) {
      throw new Error(`The public repository for ${project.folder} is not available yet.`);
    }

    const cacheKey = `${project.folder}/${repositoryPath}`;
    if (contentsCache.has(cacheKey)) return contentsCache.get(cacheKey);

    const encodedPath = repositoryPath
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');
    const requestUrl = encodedPath ? `${project.apiUrl}/${encodedPath}` : project.apiUrl;
    const request = (async () => {
      let response;
      try {
        response = await fetch(requestUrl, {
          headers: {
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
          }
        });
      } catch {
        throw new Error('Could not reach GitHub. Check your connection and try again.');
      }

      if (response.status === 404) {
        if (!repositoryPath) {
          unavailableRepositories.add(project.folder);
          throw new Error(`The public repository for ${project.folder} is not published yet.`);
        }
        throw new Error(`No such file or directory: ${repositoryPath}`);
      }
      if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
        throw new Error('GitHub API rate limit reached. Please try again later.');
      }
      if (!response.ok) {
        throw new Error(`GitHub request failed with HTTP ${response.status}.`);
      }
      return response.json();
    })();

    contentsCache.set(cacheKey, request);
    try {
      return await request;
    } catch (error) {
      contentsCache.delete(cacheKey);
      throw error;
    }
  }

  async function fetchProjectPath(project, repositoryPath = '') {
    if (repositoryPath) await fetchContents(project);
    return fetchContents(project, repositoryPath);
  }

  function projectForPath(path) {
    if (path[0] !== projectDirectory || !path[1]) {
      throw new Error(`No such directory: ${displayPath(path)}`);
    }
    const project = projects.get(path[1]);
    if (!project) throw new Error(`No such directory: ${path[1]}`);
    return project;
  }

  async function validateDirectory(path) {
    if (!path.length || (path.length === 1 && path[0] === projectDirectory)) return;
    if (path[0] !== projectDirectory || path.length < 2) {
      throw new Error(`Not a directory: ${displayPath(path)}`);
    }

    const project = projectForPath(path);
    if (path.length < 3) return;

    const contents = await fetchProjectPath(project, path.slice(2).join('/'));
    if (!Array.isArray(contents)) {
      throw new Error(`Not a directory: ${displayPath(path)}`);
    }
  }

  async function listPath(path) {
    if (!path.length) {
      appendEntries([
        { name: projectDirectory, type: 'dir' },
        { name: 'status.txt', type: 'file' }
      ]);
      return;
    }
    if (path.length === 1 && path[0] === projectDirectory) {
      appendEntries(
        [...projects.values()]
          .sort((left, right) => left.folder.localeCompare(right.folder))
          .map((project) => ({ name: project.folder, type: 'dir' }))
      );
      return;
    }

    const project = projectForPath(path);
    const contents = await fetchProjectPath(project, path.slice(2).join('/'));
    if (Array.isArray(contents)) {
      appendEntries(contents.map((entry) => ({ name: entry.name, type: entry.type })));
      return;
    }
    if (contents?.type === 'file') {
      appendEntries([{ name: contents.name, type: contents.type }]);
      return;
    }
    throw new Error(`GitHub returned an unexpected listing for ${displayPath(path)}.`);
  }

  function getInputToken() {
    const value = input.value;
    const cursor = input.selectionStart;
    if (cursor !== value.length) return null;

    let tokenStart = 0;
    let quote = null;
    for (let index = 0; index < cursor; index += 1) {
      const character = value[index];
      if (quote) {
        if (character === quote) quote = null;
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (/\s/.test(character)) {
        tokenStart = index + 1;
      }
    }

    const rawToken = value.slice(tokenStart, cursor);
    const quoteCharacter = rawToken.startsWith('"') || rawToken.startsWith("'")
      ? rawToken[0]
      : null;
    const hasClosingQuote = quoteCharacter && rawToken.endsWith(quoteCharacter);
    return {
      value,
      tokenStart,
      tokenValue: quoteCharacter
        ? rawToken.slice(1, hasClosingQuote ? -1 : undefined)
        : rawToken,
      quoteCharacter,
      beforeTokens: tokenize(value.slice(0, tokenStart))
    };
  }

  function replaceInputToken(context, completion, addSpace = false) {
    let quote = context.quoteCharacter || (/\s/.test(completion) ? '"' : null);
    if (quote && completion.includes(quote)) quote = quote === '"' ? "'" : '"';
    const replacement = quote ? `${quote}${completion}${quote}` : completion;
    input.value = `${context.value.slice(0, context.tokenStart)}${replacement}${addSpace ? ' ' : ''}`;
    input.setSelectionRange(input.value.length, input.value.length);
    updateCursorPosition();
  }

  async function getCompletionEntries(path) {
    if (!path.length) {
      return [
        { name: projectDirectory, type: 'dir' },
        { name: 'status.txt', type: 'file' }
      ];
    }
    if (path.length === 1 && path[0] === projectDirectory) {
      return [...projects.values()].map((project) => ({ name: project.folder, type: 'dir' }));
    }

    const project = projectForPath(path);
    const contents = await fetchProjectPath(project, path.slice(2).join('/'));
    return Array.isArray(contents)
      ? contents.map((entry) => ({ name: entry.name, type: entry.type }))
      : [];
  }

  async function completeInput() {
    const context = getInputToken();
    if (!context) return;

    if (!context.beforeTokens.length) {
      const matches = commands.filter((command) => command.startsWith(context.tokenValue));
      if (matches.length === 1) {
        replaceInputToken(context, matches[0], true);
      } else if (matches.length > 1) {
        const commonPrefix = matches.reduce((prefix, command) => {
          while (!command.startsWith(prefix)) prefix = prefix.slice(0, -1);
          return prefix;
        }, matches[0]);
        if (commonPrefix.length > context.tokenValue.length) {
          replaceInputToken(context, commonPrefix);
        } else {
          appendLine(matches.join('   '));
        }
      }
      return;
    }

    const [command, ...priorArgs] = context.beforeTokens;
    if (!['ls', 'cd', 'cat'].includes(command)) return;
    if (command === 'cd' && priorArgs.length) return;
    if (command === 'cat' && priorArgs.length) return;
    if (command === 'ls' && priorArgs.some((argument) => !['-F', '-a', '--all'].includes(argument))) return;

    const normalizedToken = context.tokenValue.replace(/\\/g, '/');
    const separator = normalizedToken.lastIndexOf('/');
    const pathPrefix = separator < 0 ? '' : normalizedToken.slice(0, separator + 1);
    const namePrefix = normalizedToken.slice(separator + 1);
    const parentTarget = separator < 0
      ? '.'
      : normalizedToken.slice(0, separator) || '/';
    const parentPath = resolvePath(parentTarget);
    const entries = await getCompletionEntries(parentPath);
    const matches = entries.filter((entry) => {
      if (!entry.name.startsWith(namePrefix)) return false;
      if (command === 'cd') return entry.type === 'dir';
      if (command === 'cat') return entry.type === 'file';
      return entry.type === 'dir' || entry.type === 'file';
    });
    const candidates = matches.map((entry) => ({
      ...entry,
      value: `${pathPrefix}${entry.name}${entry.type === 'dir' ? '/' : ''}`
    }));

    if (candidates.length === 1) {
      replaceInputToken(context, candidates[0].value);
      return;
    }
    if (candidates.length > 1) {
      const commonPrefix = candidates.reduce((prefix, candidate) => {
        while (!candidate.value.startsWith(prefix)) prefix = prefix.slice(0, -1);
        return prefix;
      }, candidates[0].value);
      if (commonPrefix.length > context.tokenValue.length) {
        replaceInputToken(context, commonPrefix);
      } else {
        appendEntries(candidates);
      }
    }
  }

  function isTextFile(path) {
    const fileName = path.split('/').pop();
    return /\.(c|cfg|cpp|css|csv|gradle|h|html|java|js|json|kt|md|mcmeta|properties|py|sh|toml|ts|txt|xml|ya?ml)$/i.test(fileName)
      || /^(dockerfile|license|makefile|notice|\.editorconfig|\.gitignore|\.gitmodules)$/i.test(fileName);
  }

  async function printFile(path) {
    if (path.length === 1 && path[0] === 'status.txt') {
      appendLine('Doing whatever I want.');
      return;
    }
    if (path[0] !== projectDirectory || path.length < 3) {
      throw new Error(`No such file: ${displayPath(path)}`);
    }

    const project = projectForPath(path);
    const repositoryPath = path.slice(2).join('/');
    const file = await fetchProjectPath(project, repositoryPath);
    if (Array.isArray(file)) {
      throw new Error(`Is a directory: ${displayPath(path)}`);
    }
    if (file?.type !== 'file') {
      throw new Error(`No such file: ${displayPath(path)}`);
    }
    if (!isTextFile(file.path) || file.size > 1000000 || file.encoding !== 'base64' || !file.content) {
      appendLine('This file cannot be displayed in the terminal. Open it on GitHub instead.');
      return;
    }

    const bytes = Uint8Array.from(atob(file.content.replace(/\s/g, '')), (character) => character.charCodeAt(0));
    const text = new TextDecoder().decode(bytes);
    const limit = 12000;
    const pre = document.createElement('pre');
    pre.className = 'terminal-file-content';
    pre.textContent = text.slice(0, limit);
    appendNode(pre);
    if (text.length > limit) appendLine('[output truncated at 12,000 characters]');
  }

  function showHelp() {
    appendLine('Available commands:', 'terminal-comment');
    appendLine('  ls [path]       list project files');
    appendLine('  cd [path]       change directory');
    appendLine('  pwd             show the current directory');
    appendLine('  cat <file>      print a text file');
    appendLine('  whoami          print the current user');
    appendLine('  clear           clear terminal output');
    appendLine('Use the up and down arrow keys to browse command history.');
    appendLine('Press Tab to complete commands, project folders, and file paths.');
    appendLine('Project files are fetched from public GitHub repositories. This browser terminal does not run system commands.');
  }

  async function runCommand(tokens) {
    const [command, ...args] = tokens;
    switch (command) {
      case 'help':
        showHelp();
        break;
      case 'whoami':
        appendLine(username);
        break;
      case 'pwd':
        appendLine(displayPath(currentPath));
        break;
      case 'clear':
        output.replaceChildren();
        break;
      case 'ls': {
        const pathArgs = args.filter((argument) => !['-F', '-a', '--all'].includes(argument));
        if (pathArgs.length > 1 || args.some((argument) => argument.startsWith('-') && !['-F', '-a', '--all'].includes(argument))) {
          throw new Error('Usage: ls [-F] [path]');
        }
        await listPath(resolvePath(pathArgs[0] || '.'));
        break;
      }
      case 'cd': {
        if (args.length > 1) throw new Error('Usage: cd [path]');
        const nextPath = resolvePath(args[0] || '~');
        await validateDirectory(nextPath);
        currentPath = nextPath;
        updatePathLabel();
        break;
      }
      case 'cat': {
        if (args.length !== 1) throw new Error('Usage: cat <file>');
        await printFile(resolvePath(args[0]));
        break;
      }
      default:
        throw new Error(`Command not found: ${command}. Type help to see available commands.`);
    }
  }

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      if (completionPending) return;
      completionPending = true;
      input.disabled = true;
      submitButton.disabled = true;
      completeInput().catch((error) => {
        appendLine(error instanceof Error ? error.message : 'Tab completion failed.', 'terminal-error');
      }).finally(() => {
        completionPending = false;
        input.disabled = false;
        submitButton.disabled = false;
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        updateCursorPosition();
      });
    } else if (event.key === 'ArrowUp') {
        if (!commandHistory.length) return;
        event.preventDefault();
        if (historyIndex === commandHistory.length) historyDraft = input.value;
        historyIndex = Math.max(0, historyIndex - 1);
        input.value = commandHistory[historyIndex];
        input.setSelectionRange(input.value.length, input.value.length);
        updateCursorPosition();
    } else if (event.key === 'ArrowDown' && historyIndex < commandHistory.length) {
        event.preventDefault();
        historyIndex += 1;
        input.value = historyIndex === commandHistory.length
          ? historyDraft
          : commandHistory[historyIndex];
        input.setSelectionRange(input.value.length, input.value.length);
        updateCursorPosition();
    }
  });

  ['input', 'keyup', 'click', 'select', 'scroll', 'focus'].forEach((eventName) => {
    input.addEventListener(eventName, updateCursorPosition);
  });
  input.addEventListener('blur', () => {
    input.setSelectionRange(input.value.length, input.value.length);
    updateCursorPosition();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const commandLine = input.value.trim();
    if (!commandLine) return;

    commandHistory.push(commandLine);
    if (commandHistory.length > 50) commandHistory.shift();
    historyIndex = commandHistory.length;
    historyDraft = '';
    input.value = '';
    updateCursorPosition();
    appendCommand(commandLine);
    input.disabled = true;
    submitButton.disabled = true;
    try {
      await runCommand(tokenize(commandLine));
    } catch (error) {
      appendLine(error instanceof Error ? error.message : 'The command failed.', 'terminal-error');
    } finally {
      input.disabled = false;
      submitButton.disabled = false;
      input.focus();
    }
  });

  updatePathLabel();
  input.setSelectionRange(input.value.length, input.value.length);
  updateCursorPosition();
  (async () => {
    for (const commandLine of ['whoami', 'cat ../status.txt']) {
      commandHistory.push(commandLine);
      appendCommand(commandLine);
      try {
        await runCommand(tokenize(commandLine));
      } catch (error) {
        appendLine(error instanceof Error ? error.message : 'The command failed.', 'terminal-error');
      }
    }
    historyIndex = commandHistory.length;
  })();
})();
