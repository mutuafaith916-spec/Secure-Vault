import type { EntityManager } from 'typeorm'
import { Folder } from '../entities/Folder.js'
import { HttpError } from '../types/http.js'

export async function lockOwnerFolderTree(manager: EntityManager, ownerId: string): Promise<void> {
  await manager.query(
    'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
    [ownerId, 'securevault-folder-tree'],
  )
}

export interface FolderPathEntry {
  id: string
  name: string
  parentId: string | null
}

export function validateFolderName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > 120 ||
    /[/\\\0]/.test(value) ||
    /[\u0000-\u001f]/.test(value)
  ) {
    throw new HttpError(400, 'Folder names must be 1–120 characters and cannot contain slashes or control characters.')
  }
  return value.trim()
}

export function buildFolderPaths(folders: FolderPathEntry[]): Map<string, string> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const paths = new Map<string, string>()
  const visiting = new Set<string>()

  function resolvePath(folderId: string): string {
    const knownPath = paths.get(folderId)
    if (knownPath) return knownPath
    const folder = byId.get(folderId)
    if (!folder || visiting.has(folderId)) {
      throw new HttpError(409, 'The folder hierarchy is invalid and cannot be changed.')
    }

    visiting.add(folderId)
    const parentPath = folder.parentId ? resolvePath(folder.parentId) : ''
    const path = parentPath ? `${parentPath}/${folder.name}` : folder.name
    visiting.delete(folderId)
    if (path.length > 512) {
      throw new HttpError(400, 'The folder path cannot exceed 512 characters.')
    }
    paths.set(folderId, path)
    return path
  }

  for (const folder of folders) resolvePath(folder.id)
  return paths
}

export async function listOwnerFolders(
  manager: EntityManager,
  ownerId: string,
): Promise<Folder[]> {
  return manager.getRepository(Folder).find({
    where: { ownerId },
    order: { name: 'ASC' },
    select: { id: true, ownerId: true, parentId: true, name: true, createdAt: true, updatedAt: true },
  })
}

export async function getFolderPath(
  manager: EntityManager,
  ownerId: string,
  folderId: string | null,
): Promise<string> {
  if (!folderId) return ''
  const folders = await listOwnerFolders(manager, ownerId)
  const paths = buildFolderPaths(folders)
  const path = paths.get(folderId)
  if (!path) {
    throw new HttpError(404, 'The destination folder could not be found.')
  }
  return path
}

export async function rebuildOwnerFileFolderPaths(
  manager: EntityManager,
  ownerId: string,
): Promise<void> {
  await manager.query(
    `WITH RECURSIVE folder_paths AS (
       SELECT "id", "name"::text AS "path"
       FROM "folders"
       WHERE "owner_id" = $1 AND "parent_id" IS NULL AND "deleted_at" IS NULL
       UNION ALL
       SELECT child."id", folder_paths."path" || '/' || child."name"
       FROM "folders" child
       JOIN folder_paths ON child."parent_id" = folder_paths."id"
       WHERE child."owner_id" = $1 AND child."deleted_at" IS NULL
     )
     UPDATE "files" AS file
     SET "folder" = folder_paths."path", "updated_at" = now()
     FROM folder_paths
     WHERE file."folder_id" = folder_paths."id"
       AND file."owner_id" = $1
       AND file."deleted_at" IS NULL`,
    [ownerId],
  )
}
