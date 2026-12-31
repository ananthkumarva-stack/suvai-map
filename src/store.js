// One JSON file, written atomically. Plenty for a few thousand videos, and easy to back up.
import { mkdir, readFile, rename, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'

const EMPTY = { playlistUrl: '', autoPost: true, lastSync: null, usage: { day: '', gemini: 0 }, channels: {}, videos: {}, places: {} }

export async function openStore(dir) {
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'suvai.json')
  let data
  try {
    data = { ...structuredClone(EMPTY), ...JSON.parse(await readFile(file, 'utf8')) }
  } catch (e) {
    // Never replace a file we could not read: that would lose the person's work.
    if (e.code !== 'ENOENT') throw new Error(`Cannot read ${file}: ${e.message}`)
    data = structuredClone(EMPTY)
  }
  let queue = Promise.resolve()
  return {
    data,
    save() {
      const write = async () => {
        await copyFile(file, file + '.bak').catch(() => {})
        await writeFile(file + '.tmp', JSON.stringify(data, null, 1))
        await rename(file + '.tmp', file)
      }
      queue = queue.then(write, write)
      return queue
    },
  }
}
