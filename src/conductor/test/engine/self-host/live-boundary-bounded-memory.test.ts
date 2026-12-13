// Bounded-memory fingerprinting (#3728): a pass streams file content through the hash with a
// small fixed number of files open, and its digests stay byte-identical to hashing whole files.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fingerprintProviderStateSurface } from '../../../src/engine/self-host/live-boundary.js';

const MAX_OPEN_FILES = 8;
const MAX_CHUNK_BYTES = 1024 * 1024;

const readBoundary = vi.hoisted(() => ({
  opened: [] as string[],
  open: 0,
  maxOpen: 0,
  maxChunkBytes: 0,
  wholeFileReads: [] as string[],
  specialKinds: new Map<string, 'socket' | 'fifo'>(),
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const createReadStream = (...args: Parameters<typeof actual.createReadStream>) => {
    const stream = actual.createReadStream(...args);
    readBoundary.opened.push(String(args[0]));
    readBoundary.open += 1;
    readBoundary.maxOpen = Math.max(readBoundary.maxOpen, readBoundary.open);
    stream.on('data', (chunk) => {
      readBoundary.maxChunkBytes = Math.max(readBoundary.maxChunkBytes, chunk.length);
    });
    stream.once('close', () => {
      readBoundary.open -= 1;
    });
    return stream;
  };
  return { ...actual, createReadStream };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const readFile = (...args: unknown[]) => {
    readBoundary.wholeFileReads.push(String(args[0]));
    return (actual.readFile as (...rest: unknown[]) => Promise<unknown>)(...args);
  };
  // A live socket or FIFO cannot be created portably inside a fixture, so the fs boundary
  // reports the kind for the paths a test registers.
  const stat = async (path: string) => {
    const info = await actual.stat(path);
    const kind = readBoundary.specialKinds.get(path);
    if (!kind) return info;
    return Object.assign(info, {
      isFile: () => false,
      isSocket: () => kind === 'socket',
      isFIFO: () => kind === 'fifo',
    });
  };
  return { ...actual, readFile, stat };
});

const sha256 = (content: Buffer | string): string => createHash('sha256').update(content).digest('hex');

/** Deterministic non-repeating bytes, so a dropped or reordered chunk changes the digest. */
const patternedBytes = (length: number): Buffer => {
  const bytes = Buffer.alloc(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (index * 31 + (index >>> 8)) & 0xff;
  return bytes;
};

describe('live self-host boundary bounded-memory fingerprint (#3728)', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'live-boundary-bounded-memory-'));
    Object.assign(readBoundary, { opened: [], open: 0, maxOpen: 0, maxChunkBytes: 0, wholeFileReads: [] });
    readBoundary.specialKinds.clear();
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const digests = async (provider?: 'claude' | 'codex'): Promise<Record<string, string>> => {
    const { surface } = await fingerprintProviderStateSurface({ unrelatedProviderState: root, provider });
    return Object.fromEntries(surface.manifest.map((entry) => [entry.path, entry.digest]));
  };

  it('digests regular files as the sha256 of their bytes, across chunk boundaries', async () => {
    const multiChunk = patternedBytes(2 * MAX_CHUNK_BYTES + 12345);
    const exactChunk = patternedBytes(MAX_CHUNK_BYTES);
    await mkdir(join(root, 'nested'));
    await Promise.all([
      writeFile(join(root, 'empty'), ''),
      writeFile(join(root, 'small.txt'), 'hello'),
      writeFile(join(root, 'nested', 'multi-chunk.bin'), multiChunk),
      writeFile(join(root, 'nested', 'exact-chunk.bin'), exactChunk),
    ]);

    expect(await digests()).toEqual({
      empty: sha256(''),
      'small.txt': sha256('hello'),
      [join('nested', 'multi-chunk.bin')]: sha256(multiChunk),
      [join('nested', 'exact-chunk.bin')]: sha256(exactChunk),
    });
    expect(readBoundary.maxChunkBytes).toBeGreaterThan(0);
    expect(readBoundary.maxChunkBytes).toBeLessThanOrEqual(MAX_CHUNK_BYTES);
    expect(readBoundary.wholeFileReads).toEqual([]);
  });

  it('keeps the digests of links and special entries, and never opens a socket or FIFO', async () => {
    await mkdir(join(root, 'dir'));
    await Promise.all([
      writeFile(join(root, 'target.txt'), 'linked content'),
      writeFile(join(root, 'control.sock'), ''),
      writeFile(join(root, 'pipe'), ''),
      writeFile(join(root, 'daemon.sock'), ''),
    ]);
    await Promise.all([
      symlink(join(root, 'target.txt'), join(root, 'file-link')),
      symlink(join(root, 'dir'), join(root, 'dir-link')),
      symlink(join(root, 'missing'), join(root, 'dangling-link')),
      symlink(join(root, 'daemon.sock'), join(root, 'sock-link')),
    ]);
    readBoundary.specialKinds.set(join(root, 'control.sock'), 'socket');
    readBoundary.specialKinds.set(join(root, 'sock-link'), 'socket');
    readBoundary.specialKinds.set(join(root, 'pipe'), 'fifo');

    expect(await digests()).toEqual({
      'target.txt': sha256('linked content'),
      'daemon.sock': sha256(''),
      'file-link': sha256('linked content'),
      'dir-link': sha256(join(root, 'dir')),
      'dangling-link': sha256(join(root, 'missing')),
      'control.sock': sha256('special:socket:'),
      'sock-link': sha256(`special:socket:${join(root, 'daemon.sock')}`),
      pipe: sha256('special:fifo:'),
    });
    const neverRead = [join(root, 'control.sock'), join(root, 'sock-link'), join(root, 'pipe')];
    expect(readBoundary.opened.filter((path) => neverRead.includes(path))).toEqual([]);
    expect(readBoundary.wholeFileReads).toEqual([]);
  });

  it('keeps the semantic-empty-json digest and reads whole only the files that need parsing', async () => {
    await writeFile(join(root, 'remote-settings.json'), ' {}\n');
    await writeFile(join(root, 'other.json'), '{}');
    expect(await digests('claude')).toEqual({
      'remote-settings.json': sha256('semantic-empty-json'),
      'other.json': sha256('{}'),
    });
    expect(readBoundary.wholeFileReads).toEqual([join(root, 'remote-settings.json')]);

    await writeFile(join(root, 'remote-settings.json'), '{"managed":true}');
    expect((await digests('claude'))['remote-settings.json']).toBe(sha256('{"managed":true}'));
    // The same name is ordinary content for a provider that declares no semantic-empty files.
    await writeFile(join(root, 'remote-settings.json'), '{}');
    expect((await digests('codex'))['remote-settings.json']).toBe(sha256('{}'));
  });

  it('never holds more than a fixed number of files open, however many the surface has', async () => {
    const names = Array.from({ length: 60 }, (_, index) => `file-${String(index).padStart(2, '0')}.bin`);
    await Promise.all(names.map((name, index) => writeFile(join(root, name), patternedBytes(4096 + index))));

    const result = await digests();

    expect(Object.keys(result).sort()).toEqual(names);
    expect([...readBoundary.opened].sort()).toEqual(names.map((name) => join(root, name)));
    expect(readBoundary.maxOpen).toBeGreaterThan(0);
    expect(readBoundary.maxOpen).toBeLessThanOrEqual(MAX_OPEN_FILES);
    expect(readBoundary.open).toBe(0);
    expect(readBoundary.wholeFileReads).toEqual([]);
  });

  it('rejects with the read error and stops opening further files', async () => {
    if (process.getuid?.() === 0) return; // root reads through mode bits; nothing to observe
    const names = Array.from({ length: 200 }, (_, index) => `file-${String(index).padStart(3, '0')}.bin`);
    await Promise.all(names.map((name) => writeFile(join(root, name), 'x')));
    await chmod(join(root, 'file-000.bin'), 0o000);

    await expect(digests()).rejects.toMatchObject({ code: 'EACCES' });
    expect(readBoundary.opened.length).toBeLessThan(names.length);
  });
});
