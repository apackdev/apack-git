// A checkout is the same one whichever folder of it was opened, and whatever link or spelling led there. A file is named
// as git names it, from the top of the checkout, and every read, write, watch and question of trust answers alike.
// Every git is a real one, and every link is one that Windows makes without asking for rights.
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitRepository, GitWatcherService } from '../src/index.js';
import { run } from './_support/process.js';
import { removeDirectory } from './_support/remove.js';
import { settles } from './_support/settles.js';

const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const git = async (cwd: string, ...args: string[]) => (await run('git', ['-C', cwd, ...args])).stdout.trim();

/** A folder of the checkout, and a file in it that has changed since it was committed twice, under another name at first */
const FOLDER = 'src';
const FILE = 'src/b.txt';
const COMMITTED = 'b one\nb two\n';
const STAGED = 'b one\nb staged\n';
const NOW = 'b one\nb now\n';

type Checkout = Awaited<ReturnType<typeof checkout>>;
async function checkout(name = 'checkout') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'apack-ways-in-')));
  cleanups.push(() => removeDirectory(base));
  const top = path.join(base, 'real', name);
  const write = (file: string, content: string) => fs.writeFileSync(path.join(top, file), content);
  fs.mkdirSync(path.join(top, FOLDER), { recursive: true });
  await git(top, 'init', '--quiet', '--initial-branch=main');
  fs.writeFileSync(path.join(top, '.git', 'info', 'exclude'), 'linked\n');
  write('a.txt', 'a one\n');
  // The same name in the folder as at the top: whoever takes the one for the other answers with the wrong file
  write('src/a.txt', 'a of the folder\n');
  write('src/old.txt', 'b one\nb first\n');
  await git(top, 'add', '.');
  await git(top, 'commit', '--quiet', '-m', 'first');
  await git(top, 'mv', 'src/old.txt', FILE);
  await git(top, 'commit', '--quiet', '-m', 'renamed');
  write(FILE, COMMITTED);
  await git(top, 'commit', '--quiet', '-am', 'second');
  write(FILE, STAGED);
  await git(top, 'add', FILE);
  write(FILE, NOW);
  const link = (to: string, name: string) => {
    fs.symlinkSync(to, path.join(base, name), 'junction');
    return path.join(base, name);
  };
  return { base, top, write, link };
}

const ignoresCase = fs.existsSync(os.tmpdir().toUpperCase()) && fs.existsSync(os.tmpdir().toLowerCase());

/** How a checkout is opened: the folder a host names, and where in the checkout that is */
const WAYS: { way: string; open: (at: Checkout) => string; at: '' | typeof FOLDER; isThere?: boolean }[] = [
  { way: 'as it is', open: ({ top }) => top, at: '' },
  { way: 'through a link to it', open: ({ top, link }) => link(top, 'to-it'), at: '' },
  { way: 'through a link to the folder it is in', open: ({ top, link }) => path.join(link(path.dirname(top), 'above'), path.basename(top)), at: '' },
  // Two spellings of one folder only where the file system ignores case
  { way: 'spelled in other capitals', open: ({ top }) => path.join(path.dirname(top), 'CHECKOUT'), at: '', isThere: ignoresCase },
  { way: 'at a folder of it', open: ({ top }) => path.join(top, FOLDER), at: FOLDER },
  { way: 'through a link to a folder of it', open: ({ top, link }) => link(path.join(top, FOLDER), 'to-a-folder'), at: FOLDER },
  // As a package manager links the packages of a repository into it. By that spelling the folder is in the checkout too, and
  // git has nothing there
  { way: 'through a link in it to a folder of it', open: ({ top, link }) => link(path.join(top, FOLDER), 'real/checkout/linked'), at: FOLDER },
];

describe.each(WAYS)('a checkout opened $way', ({ open, at, isThere = true }) => {
  const case_ = it.skipIf(!isThere);

  async function opened() {
    const made = await checkout();
    const folder = open(made);
    const repo = new GitRepository(folder);
    cleanups.push(() => repo.close());
    /** A file by its whole path, through the folder that was opened */
    const whole = (file: string) => path.join(folder, path.relative(at, file));
    const another = made.link(made.top, 'another');
    /** All that a file can be named by: as git names it, and by its whole path as opened, as it is, and through another link */
    const named = (file: string) => [file, whole(file), path.join(made.top, file), path.join(another, file)];
    return { ...made, folder, repo, whole, named };
  }

  case_('reads a file as it is, as it is staged and as it was committed, by git\'s name for it and by its whole path', async () => {
    const { repo, named } = await opened();
    expect((await repo.readStatus()).map(row => row.path)).toEqual([FILE, FILE]);

    for (const file of named(FILE)) {
      expect(await repo.readFileContent(file, 'HEAD'), file).toBe(COMMITTED);
      expect(await repo.readFileContent(file, 'index'), file).toBe(STAGED);
      expect(await repo.readFileContent(file), file).toBe(NOW);
      expect(String(await repo.readFileBytes(file, 'HEAD')), file).toBe(COMMITTED);
      expect(String(await repo.readFileBytes(file, 'index')), file).toBe(STAGED);
      expect(String(await repo.readFileBytes(file)), file).toBe(NOW);
    }
    // Of two files of one name, the one that git means by it
    for (const side of ['HEAD', 'index', 'working'] as const) {
      expect(await repo.readFileContent('a.txt', side)).toBe('a one\n');
      expect(await repo.readFileContent('src/a.txt', side)).toBe('a of the folder\n');
    }
  });

  case_('reads a file that is no longer there, whose folder is gone too, as it was committed', async () => {
    const { top, repo, named } = await opened();
    fs.rmSync(path.join(top, FILE));
    if (at === '') fs.rmSync(path.join(top, FOLDER), { recursive: true });

    for (const file of named(FILE)) expect(await repo.readFileContent(file, 'HEAD'), file).toBe(COMMITTED);
    expect(await repo.readFileBytes(FILE)).toBeUndefined();
  });

  case_('draws what changed: of one file, of one that git does not track, and of several', async () => {
    const { top, write, repo, named } = await opened();
    write('src/new.txt', 'new\n');
    write('src/packed.dat', 'plain text\n');
    write('src/[id].txt', 'one of a kind\n');
    write('src/i.txt', 'i\n');
    write('.gitattributes', '*.dat binary\n');
    await git(top, 'add', 'src/[id].txt', 'src/i.txt');

    expect(await repo.readDiff(FILE, false)).toContain('-b staged\n+b now\n');
    expect(await repo.readDiff(FILE, true)).toContain('-b two\n+b staged\n');
    expect(await repo.readHunks(FILE, false)).toHaveLength(1);
    expect(await repo.readDiff('src/new.txt', false)).toContain('+++ b/src/new.txt\n@@ -0,0 +1 @@\n+new\n');
    // What an attribute says of a file is read from the top as well
    expect(await repo.readDiff('src/packed.dat', false)).toContain('Binary files /dev/null and b/src/packed.dat differ');

    const byName = await repo.readDiffs([FILE, 'src/new.txt']);
    expect(byName).toContain('-b two\n+b now\n');
    expect(byName).toContain('+++ b/src/new.txt\n');
    const added = named('src/new.txt');
    for (const [spelling, file] of named(FILE).entries()) expect(await repo.readDiffs([file, added[spelling]!]), file).toBe(byName);
    // A name is that name, whatever a pattern would read in it
    expect((await repo.readDiffs(['src/[id].txt'])).match(/^diff --git .*$/gm)).toEqual(['diff --git a/src/[id].txt b/src/[id].txt']);
  });

  case_('says who changed a file, and what happened to it across its renames, a page at a time', async () => {
    const { top, repo, named } = await opened();
    // With this set, git names a file from the folder it runs in
    await git(top, 'config', 'diff.relative', 'true');
    for (const file of named(FILE)) {
      expect((await repo.blame(file, { revision: 'HEAD' })).map(line => line.summary), file).toEqual(['first', 'second']);

      const subjects: string[] = [];
      let page = await repo.history({ path: file, limit: 1 });
      for (;;) {
        subjects.push(...page.commits.map(commit => commit.subject));
        if (!page.cursor) break;
        page = await repo.history({ cursor: page.cursor, limit: 1 });
      }
      expect(subjects, file).toEqual(['second', 'renamed', 'first']);
    }
    expect((await repo.blame('a.txt'))[0]!.originalPath, 'the one at the top, and not its namesake in the folder').toBe('a.txt');
  });

  // Windows has no file with a colon in its name
  (isThere && process.platform !== 'win32' ? it : it.skip)('reads a file with a colon in its name as a branch has it', async () => {
    const { top, write, repo } = await opened();
    write('src/a:b.txt', 'colon\n');
    await git(top, 'add', 'src/a:b.txt');
    await git(top, 'commit', '--quiet', '-m', 'colon');
    expect(await repo.readFileContentFromBranch('src/a:b.txt', 'main')).toBe('colon\n');
  });

  case_('stages, unstages and discards a change, and puts back what the discard removed', async () => {
    const { top, write, repo } = await opened();
    write('src/new.txt', 'new\n');

    await repo.stageFiles([FILE, 'src/new.txt']);
    expect(await git(top, 'show', `:${FILE}`)).toBe(NOW.trim());
    await repo.unstageFiles([FILE, 'src/new.txt']);
    expect(await git(top, 'diff', '--cached', '--name-only')).toBe('');

    const { id } = await repo.revertFiles([FILE, 'src/new.txt']);
    expect(fs.readFileSync(path.join(top, FILE), 'utf8')).toBe(COMMITTED);
    expect(fs.existsSync(path.join(top, 'src/new.txt'))).toBe(false);
    expect((await repo.undo(id!)).discard?.restored).toEqual([FILE, 'src/new.txt']);
    expect(fs.readFileSync(path.join(top, FILE), 'utf8')).toBe(NOW);
  });

  case_('is watched, all of it: a file and a branch that another program changes are news', async () => {
    const { top, write, folder, repo } = await opened();
    const watcher = new GitWatcherService(folder);
    cleanups.push(() => watcher.stopWatching());
    let checking: Promise<unknown> = Promise.resolve();
    const named = new Set<string>();
    const news = { files: new Set<string>(), refs: false };
    cleanups.push(() => checking);
    watcher.setGitRepository(repo);
    watcher.setChangeCallback((paths) => {
      if (Array.isArray(paths)) for (const file of paths) named.add(file);
      repo.noteChanged(paths);
      checking = checking.then(() => repo.refreshSnapshot('noted')).then((changed) => {
        for (const file of changed.files ?? []) news.files.add(file);
        news.refs ||= changed.refs;
      });
    });
    await watcher.startWatching(new AbortController().signal);
    await repo.refreshSnapshot();
    expect(repo.hasWatchFailed).toBe(false);

    // Beside the folder that was opened as well as in it, since the status says what changed in both
    for (const file of [FILE, 'a.txt']) {
      let times = 0;
      await settles(() => {
        // Again until then: what is written before the platform delivers has no event
        write(file, `written by another program, ${++times}\n`);
        expect([...named]).toContain(file);
      });
      await settles(() => { expect([...news.files]).toContain(file); });
    }
    await git(top, 'branch', 'made-elsewhere');
    await settles(() => { expect(news.refs).toBe(true); });
  });

  case_('says which folders git ignores, which its watch leaves out', async () => {
    const { write, top, repo } = await opened();
    write('.gitignore', 'out\n');
    for (const folder of ['out', 'src/out']) {
      fs.mkdirSync(path.join(top, folder));
      write(`${folder}/made.js`, 'made\n');
    }
    // A link in the checkout is ignored too. What Windows has for one is a folder to git, so there it is among them
    const link = process.platform === 'win32' && fs.existsSync(path.join(top, 'linked')) ? ['linked'] : [];
    expect(await repo.listIgnoredDirectories()).toEqual([...link, 'out', 'src/out']);
  });

  case_('is asked about before it runs anything, and again once a file its settings include names a program', async () => {
    const { top, folder } = await opened();
    const repo = new GitRepository(folder);
    const hook = path.join(top, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\n', { mode: 0o755 });
    const included = path.join(top, '.git', 'extra.config');
    fs.writeFileSync(included, '[user]\n\tname = somebody\n');
    await git(top, 'config', 'include.path', 'extra.config');

    const { repository, asks } = await repo.readTrust();
    expect(repository).toBe(path.join(top, '.git'));
    expect(asks).toEqual([{ kind: 'hook', name: 'pre-commit', file: hook }]);

    fs.writeFileSync(included, '[user]\n\tname = somebody\n[diff]\n\texternal = a-program\n');
    expect((await repo.readTrust()).asks).toEqual([
      { kind: 'setting', key: 'diff.external', value: 'a-program', file: included },
      { kind: 'hook', name: 'pre-commit', file: hook },
    ]);
  });

  case_('is found as the repository of the folder that was opened', async () => {
    const { top, folder } = await opened();
    const { repositories } = await GitRepository.repositoriesUnder(folder);
    expect(repositories).toEqual([{ path: expect.any(String), relative: at === '' ? '' : '..', kind: 'top' }]);
    expect(fs.realpathSync.native(repositories[0]!.path)).toBe(top);
    // By the path its host knows it by, where that leads there
    if (at === '') expect(repositories[0]!.path).toBe(folder);
  });

  case_('refuses a file outside it: by `..`, by a name that begins the same, and through a link inside it', async () => {
    const { base, top, repo, whole } = await opened();
    fs.writeFileSync(path.join(base, 'real', 'secret.txt'), 'outside\n');
    fs.mkdirSync(`${top}-other`);
    fs.writeFileSync(path.join(`${top}-other`, 'secret.txt'), 'outside\n');
    fs.symlinkSync(`${top}-other`, path.join(top, FOLDER, 'out'), 'junction');

    const outside = ['../secret.txt', 'src/../../secret.txt', `../${path.basename(top)}-other/secret.txt`, path.join(`${top}-other`, 'secret.txt'), path.join(base, 'real', 'secret.txt')];
    for (const file of outside) {
      for (const side of ['HEAD', 'index', 'working'] as const) {
        await expect(repo.readFileContent(file, side), `${file} of ${side}`).rejects.toThrow('Path escapes repository');
        await expect(repo.readFileBytes(file, side), `${file} of ${side}`).rejects.toThrow('Path escapes repository');
      }
      await expect(repo.blame(file), file).rejects.toThrow('Path escapes repository');
      await expect(repo.history({ path: file }), file).rejects.toThrow('Path escapes repository');
    }
    for (const file of ['src/out/secret.txt', whole('src/out/secret.txt')]) {
      await expect(repo.readFileContent(file), file).rejects.toThrow('Path escapes repository');
      expect(await repo.readFileContent(file, 'HEAD'), 'a commit has none of that name').toBe('');
    }
    for (const file of ['', 'src/b.txt\0.png']) await expect(repo.readFileContent(file, 'HEAD')).rejects.toThrow('Invalid path');
  });

  // On Windows a link to a file takes rights that a spec does not have
  (isThere && process.platform !== 'win32' ? it : it.skip)('refuses what a linked file inside it leads to outside it', async () => {
    const { base, top, repo, whole } = await opened();
    fs.writeFileSync(path.join(base, 'secret.txt'), 'outside\n');
    fs.symlinkSync(path.join(base, 'secret.txt'), path.join(top, 'src/leads-out.txt'));
    for (const file of ['src/leads-out.txt', whole('src/leads-out.txt')]) {
      await expect(repo.readFileContent(file), file).rejects.toThrow('through a symbolic link');
      await expect(repo.readFileBytes(file), file).rejects.toThrow('through a symbolic link');
    }
  });
});

// Windows lets no name end with a space
const SPACED = process.platform === 'win32' ? ' checkout' : ' checkout ';
it.each(['', ' folder'])('reads a checkout whose name and folders begin and end with a space, opened at %j', async (at) => {
  const { top, write } = await checkout(SPACED);
  fs.mkdirSync(path.join(top, ' folder'));
  write(' folder/c.txt', 'c one\n');
  await git(top, 'add', ' folder/c.txt');
  await git(top, 'commit', '--quiet', '-m', 'third', '--', ' folder/c.txt');
  write(' folder/c.txt', 'c now\n');
  const repo = new GitRepository(path.join(top, at));
  cleanups.push(() => repo.close());

  for (const file of [' folder/c.txt', path.join(top, ' folder/c.txt')]) {
    expect(await repo.readFileContent(file, 'HEAD'), file).toBe('c one\n');
    expect(await repo.readFileContent(file), file).toBe('c now\n');
    expect(await repo.readDiffs([file]), file).toContain('-c one\n+c now\n');
    expect(await repo.blame(file, { revision: 'HEAD' }), file).toHaveLength(1);
    expect((await repo.history({ path: file })).commits.map(commit => commit.subject), file).toEqual(['third']);
  }
});
