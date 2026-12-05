import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'

interface VaultFile {
  id: string
  ownerId: string
  owner: { id: string; fullName: string; email: string }
  originalName: string
  fileSize: string
  mimeType: string
  createdAt: string
  updatedAt: string
  folder: string
  folderId: string | null
  tags: string[]
  currentVersion?: number
  access: 'OWNER' | 'SHARED'
  permission: 'VIEW' | 'DOWNLOAD'
  classification: 'STANDARD' | 'CONFIDENTIAL' | 'HIGHLY_CONFIDENTIAL'
}

interface VaultFolder {
  id: string
  name: string
  parentId: string | null
  path: string
  createdAt: string
  updatedAt: string
  childCount: number
  fileCount: number
}

interface DeletedFolder {
  id: string
  name: string
  parentId: string | null
  parentName: string | null
  deletedAt: string
  fileCount: number
  folderCount: number
}

interface VaultFileVersion {
  id: string | null
  versionNumber: number
  fileSize: string
  mimeType: string
  createdAt: string
  createdBy: { id: string; fullName: string; email: string } | null
  current: boolean
}

interface FileShareGrant {
  id: string
  email: string
  fullName: string
  permission: 'VIEW' | 'DOWNLOAD'
  expiresAt: string | null
  expired: boolean
}

interface FileBackup {
  id: string
  status: 'COMPLETED'
  createdAt: string
}

interface DeletedFile {
  id: string
  originalName: string
  fileSize: string
  deletedAt: string
  backupId: string | null
  deletedByFolderId?: string | null
  folderDeleted?: boolean
}

interface AuditEvent {
  id: string
  action: string
  createdAt: string
  actor: { fullName: string; email: string } | null
  file: { id: string; originalName: string } | null
}

interface FileOverview {
  filesOwned: number
  storageUsedBytes: string
  storageQuotaBytes: string | null
  storageRemainingBytes: string | null
  storageUsagePercentage: number | null
  storageByFileType: Array<{ label: string; bytes: string }>
  storageByFolder: Array<{ label: string; bytes: string }>
  storageByClassification: Array<{ label: string; bytes: string }>
  sharesGiven: number
  sharesReceived: number
  backups: { completed: number; pending: number; failed: number }
  account: {
    fullName: string
    email: string
    role: 'USER' | 'ADMIN'
    mfaEnabled: boolean
    profession: string | null
    professionOther: string | null
    organization: string | null
    identityVerificationStatus: 'PENDING' | 'APPROVED' | 'REJECTED'
    identityReviewedAt: string | null
  }
  recentActivity: AuditEvent[]
}

interface ApiResult {
  success: boolean
  message?: string
  files?: VaultFile[]
  folders?: VaultFolder[]
  deletedFolders?: DeletedFolder[]
  backups?: FileBackup[]
  deletedFiles?: DeletedFile[]
  shares?: FileShareGrant[]
  auditLogs?: AuditEvent[]
  overview?: FileOverview
  share?: FileShareGrant
  versions?: VaultFileVersion[]
  currentVersion?: number
  challengeToken?: string
  authorizationToken?: string
}

type Notice = { type: 'success' | 'error'; message: string }
const maximumUploadBytes = 5 * 1024 * 1024
type StepUpAction =
  | 'DOWNLOAD_CONFIDENTIAL'
  | 'DOWNLOAD_HIGHLY_CONFIDENTIAL'
  | 'FILE_SHARE'
  | 'RESTORE_FILE_VERSION'
  | 'PREVIEW_CONFIDENTIAL'
  | 'PREVIEW_HIGHLY_CONFIDENTIAL'

interface PendingStepUp {
  action: StepUpAction
  resourceId: string
  challengeToken: string
  complete: (authorizationToken: string) => Promise<void>
}

async function fetchWithSession(url: string, init: RequestInit = {}): Promise<Response> {
  const request = () => fetch(url, { ...init, credentials: 'include' })
  let response = await request()
  if (response.status === 401) {
    const refresh = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    })
    if (refresh.ok) {
      response = await request()
    }
  }
  return response
}

function encodeBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data)
  const chunkSize = 0x8000
  let binary = ''
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
  }
  return btoa(binary)
}

function formatFileSize(fileSize: string): string {
  const bytes = Number(fileSize)
  if (!Number.isFinite(bytes) || bytes < 0) {
    return 'Size unavailable'
  }
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function getLocalDateKey(value: string): string {
  const date = new Date(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function getFolderBreadcrumbs(folders: VaultFolder[], folderId: string | null): VaultFolder[] {
  const foldersById = new Map(folders.map((folder) => [folder.id, folder]))
  const breadcrumbs: VaultFolder[] = []
  const visited = new Set<string>()
  let currentId = folderId
  while (currentId) {
    const folder = foldersById.get(currentId)
    if (!folder || visited.has(currentId)) break
    visited.add(currentId)
    breadcrumbs.push(folder)
    currentId = folder.parentId
  }
  return breadcrumbs.reverse()
}

function getFolderDescendantIds(folders: VaultFolder[], rootId: string): Set<string> {
  const descendants = new Set([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const folder of folders) {
      if (folder.parentId && descendants.has(folder.parentId) && !descendants.has(folder.id)) {
        descendants.add(folder.id)
        changed = true
      }
    }
  }
  return descendants
}

const workspaceNames: Record<string, string> = {
  HEALTHCARE: 'Healthcare workspace',
  LEGAL: 'Legal workspace',
  FINANCE: 'Finance workspace',
  EDUCATION: 'Education workspace',
  BUSINESS: 'Business workspace',
  IT_CYBERSECURITY: 'IT & cybersecurity workspace',
  GOVERNMENT: 'Government workspace',
  STUDENT: 'Student workspace',
  OTHER: 'Professional workspace',
}

const professionFileLabels: Record<string, string> = {
  HEALTHCARE: 'Medical and healthcare files',
  LEGAL: 'Case and legal files',
  FINANCE: 'Financial and tax files',
  EDUCATION: 'Academic and research files',
  BUSINESS: 'Business and project files',
  IT_CYBERSECURITY: 'Technical and security files',
  GOVERNMENT: 'Administrative files',
  STUDENT: 'Academic files',
  OTHER: 'Professional files',
}

function FileDashboardPage() {
  const navigate = useNavigate()
  const { profession: routeProfession } = useParams()
  const fileInput = useRef<HTMLInputElement>(null)
  const versionFileInput = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<VaultFile[]>([])
  const [folders, setFolders] = useState<VaultFolder[]>([])
  const [deletedFolders, setDeletedFolders] = useState<DeletedFolder[]>([])
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null)
  const [fileSearch, setFileSearch] = useState('')
  const [fileTypeFilter, setFileTypeFilter] = useState('all')
  const [fileMimeFilter, setFileMimeFilter] = useState('all')
  const [fileSort, setFileSort] = useState<'newest' | 'oldest' | 'name' | 'size' | 'type'>('newest')
  const [minimumFileSize, setMinimumFileSize] = useState('')
  const [maximumFileSize, setMaximumFileSize] = useState('')
  const [uploadedAfter, setUploadedAfter] = useState('')
  const [uploadedBefore, setUploadedBefore] = useState('')
  const [modifiedAfter, setModifiedAfter] = useState('')
  const [modifiedBefore, setModifiedBefore] = useState('')
  const [ownerFilter, setOwnerFilter] = useState('all')
  const [folderFilter, setFolderFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('all')
  const [classificationFilter, setClassificationFilter] = useState('all')
  const [uploadFolderId, setUploadFolderId] = useState<string | null>(null)
  const [uploadTags, setUploadTags] = useState('')
  const [folderDialog, setFolderDialog] = useState<{
    mode: 'create' | 'rename' | 'move'
    folder: VaultFolder | null
  } | null>(null)
  const [folderName, setFolderName] = useState('')
  const [folderDestinationId, setFolderDestinationId] = useState<string | null>(null)
  const [fileAction, setFileAction] = useState<{ mode: 'move' | 'copy'; file: VaultFile } | null>(null)
  const [fileDestinationId, setFileDestinationId] = useState<string | null>(null)
  const [isSavingFolder, setIsSavingFolder] = useState(false)
  const [isSavingFileAction, setIsSavingFileAction] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [busyFileId, setBusyFileId] = useState<string | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [isExporting, setIsExporting] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [sharingFile, setSharingFile] = useState<VaultFile | null>(null)
  const [shares, setShares] = useState<FileShareGrant[]>([])
  const [shareEmail, setShareEmail] = useState('')
  const [sharePermission, setSharePermission] = useState<'VIEW' | 'DOWNLOAD'>('VIEW')
  const [shareExpiry, setShareExpiry] = useState('')
  const [isLoadingShares, setIsLoadingShares] = useState(false)
  const [isSavingShare, setIsSavingShare] = useState(false)
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>([])
  const [deletedFiles, setDeletedFiles] = useState<DeletedFile[]>([])
  const [overview, setOverview] = useState<FileOverview | null>(null)
  const [isRequestingPasswordReset, setIsRequestingPasswordReset] = useState(false)
  const [classification, setClassification] = useState<VaultFile['classification']>('STANDARD')
  const [pendingStepUp, setPendingStepUp] = useState<PendingStepUp | null>(null)
  const [verificationCode, setVerificationCode] = useState('')
  const [verifyingStepUp, setVerifyingStepUp] = useState(false)
  const [replaceTarget, setReplaceTarget] = useState<VaultFile | null>(null)
  const [versionDialogFile, setVersionDialogFile] = useState<VaultFile | null>(null)
  const [fileVersions, setFileVersions] = useState<VaultFileVersion[]>([])
  const [isLoadingVersions, setIsLoadingVersions] = useState(false)
  const [versionPreview, setVersionPreview] = useState<{
    url: string
    mimeType: string
    versionNumber: number
  } | null>(null)
  const ownedFileCount = overview?.filesOwned
  const sharedWithMeCount = overview?.sharesReceived
  const storageUsed = overview?.storageUsedBytes
  const storageBreakdowns = [
    { title: 'By file type', items: overview?.storageByFileType ?? [] },
    { title: 'By folder', items: overview?.storageByFolder ?? [] },
    { title: 'By classification', items: overview?.storageByClassification ?? [] },
  ]

  async function requestStepUp(
    action: StepUpAction,
    resourceId: string,
    complete: (authorizationToken: string) => Promise<void>,
  ) {
    try {
      const response = await fetchWithSession('/api/v1/security/step-up/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, resourceId }),
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.challengeToken) {
        setNotice({ type: 'error', message: result.message || 'An email verification code could not be sent.' })
        return
      }
      setVerificationCode('')
      setPendingStepUp({ action, resourceId, challengeToken: result.challengeToken, complete })
    } catch {
      setNotice({ type: 'error', message: 'An email verification code could not be sent. Check your connection.' })
    }
  }

  async function verifyStepUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pendingStepUp) return
    setVerifyingStepUp(true)
    try {
      const response = await fetchWithSession('/api/v1/security/step-up/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: pendingStepUp.challengeToken, code: verificationCode }),
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.authorizationToken) {
        setNotice({ type: 'error', message: result.message || 'The verification code could not be confirmed.' })
        return
      }
      const pending = pendingStepUp
      setPendingStepUp(null)
      await pending.complete(result.authorizationToken)
    } catch {
      setNotice({ type: 'error', message: 'The security action could not be completed. Please retry.' })
    } finally {
      setVerifyingStepUp(false)
    }
  }
  useEffect(() => {
    if (!routeProfession || !overview) return
    const expectedProfession = overview.account.profession?.toLowerCase().replaceAll('_', '-') || 'professional'
    if (routeProfession !== expectedProfession) {
      navigate(`/dashboard/${expectedProfession}`, { replace: true })
    }
  }, [navigate, overview, routeProfession])
  const browsingFiles = currentFolderId === null
    ? files
    : files.filter((file) => file.access === 'OWNER' && file.folderId === currentFolderId)
  const filteredFiles = browsingFiles.filter((file) => {
    const matchesSearch = file.originalName
      .toLowerCase()
      .includes(fileSearch.trim().toLowerCase())

    const extension = file.originalName.split('.').pop()?.toLowerCase() ?? ''
    const fileSize = Number(file.fileSize)
    const uploadedDate = getLocalDateKey(file.createdAt)
    const modifiedDate = getLocalDateKey(file.updatedAt)

    const imageTypes = ['gif', 'jpeg', 'jpg', 'png', 'webp']
    const documentTypes = ['doc', 'docx', 'pdf', 'ppt', 'pptx', 'txt']
    const spreadsheetTypes = ['csv', 'xls', 'xlsx']

    const matchesType =
      fileTypeFilter === 'all' ||
      (fileTypeFilter === 'images' && imageTypes.includes(extension)) ||
      (fileTypeFilter === 'documents' && documentTypes.includes(extension)) ||
      (fileTypeFilter === 'spreadsheets' && spreadsheetTypes.includes(extension)) ||
      (fileTypeFilter === 'other' &&
        !imageTypes.includes(extension) &&
        !documentTypes.includes(extension) &&
        !spreadsheetTypes.includes(extension))

    return matchesSearch &&
      matchesType &&
      (fileMimeFilter === 'all' || file.mimeType === fileMimeFilter) &&
      (minimumFileSize === '' || fileSize >= Number(minimumFileSize)) &&
      (maximumFileSize === '' || fileSize <= Number(maximumFileSize)) &&
      (!uploadedAfter || uploadedDate >= uploadedAfter) &&
      (!uploadedBefore || uploadedDate <= uploadedBefore) &&
      (!modifiedAfter || modifiedDate >= modifiedAfter) &&
      (!modifiedBefore || modifiedDate <= modifiedBefore) &&
      (ownerFilter === 'all' || file.ownerId === ownerFilter) &&
      (folderFilter === 'all' || file.folder === folderFilter) &&
      (tagFilter === 'all' || file.tags.includes(tagFilter)) &&
      (classificationFilter === 'all' || file.classification === classificationFilter)
  })
  const sortedFiles = [...filteredFiles].sort((first, second) => {
    if (fileSort === 'name') {
      return first.originalName.localeCompare(second.originalName, undefined, { sensitivity: 'base' })
    }
    if (fileSort === 'size') {
      return Number(first.fileSize) - Number(second.fileSize)
    }
    if (fileSort === 'type') {
      return first.mimeType.localeCompare(second.mimeType) ||
        first.originalName.localeCompare(second.originalName, undefined, { sensitivity: 'base' })
    }
    const dateOrder = new Date(first.updatedAt).getTime() - new Date(second.updatedAt).getTime()
    return fileSort === 'oldest' ? dateOrder : -dateOrder
  })
  const currentFolder = folders.find((folder) => folder.id === currentFolderId) ?? null
  const folderBreadcrumbs = getFolderBreadcrumbs(folders, currentFolderId)
  const childFolders = folders.filter((folder) => folder.parentId === currentFolderId)
  const folderMoveExcludedIds = folderDialog?.mode === 'move' && folderDialog.folder
    ? getFolderDescendantIds(folders, folderDialog.folder.id)
    : new Set<string>()

  const loadDeletedFiles = useCallback(async (): Promise<void> => {
    try {
      const response = await fetchWithSession('/api/v1/files/trash')
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.deletedFiles) {
        setNotice({
          type: 'error',
          message: result.message || 'Recently deleted files could not be loaded.',
        })
        return
      }
      setDeletedFiles(result.deletedFiles)
    } catch {
      setNotice({
        type: 'error',
        message: 'Recently deleted files could not be loaded. Check your connection.',
      })
    }
  }, [navigate])

  const loadFolders = useCallback(async (): Promise<void> => {
    try {
      const response = await fetchWithSession('/api/v1/files/folders')
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.folders) {
        setNotice({ type: 'error', message: result.message || 'Folders could not be loaded.' })
        return
      }
      setFolders(result.folders)
      setCurrentFolderId((current) =>
        current && !result.folders?.some((folder) => folder.id === current) ? null : current,
      )
      setUploadFolderId((current) =>
        current && !result.folders?.some((folder) => folder.id === current) ? null : current,
      )
    } catch {
      setNotice({ type: 'error', message: 'Folders could not be loaded. Check your connection.' })
    }
  }, [navigate])

  const loadDeletedFolders = useCallback(async (): Promise<void> => {
    try {
      const response = await fetchWithSession('/api/v1/files/folders/trash')
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.deletedFolders) {
        setNotice({ type: 'error', message: result.message || 'Deleted folders could not be loaded.' })
        return
      }
      setDeletedFolders(result.deletedFolders)
    } catch {
      setNotice({ type: 'error', message: 'Deleted folders could not be loaded. Check your connection.' })
    }
  }, [navigate])

  const loadOverview = useCallback(async (): Promise<void> => {
    try {
      const response = await fetchWithSession('/api/v1/files/overview')
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.overview) {
        setNotice({ type: 'error', message: result.message || 'Account overview could not be loaded.' })
        return
      }
      setOverview(result.overview)
    } catch {
      setNotice({ type: 'error', message: 'Account overview could not be loaded. Check your connection.' })
    }
  }, [navigate])

  useEffect(() => {
    let isMounted = true
    async function loadInitialFiles() {
      try {
        const response = await fetchWithSession('/api/v1/files')
        if (response.status === 401) {
          navigate('/login', { replace: true })
          return
        }
        const result = await response.json() as ApiResult
        if (!isMounted) {
          return
        }
        if (!response.ok || !result.success || !result.files) {
          setNotice({
            type: 'error',
            message: result.message || 'Your files could not be loaded. Please try again.',
          })
          return
        }
        setFiles(result.files)
        await loadOverview()
        await loadDeletedFiles()
        await loadFolders()
        await loadDeletedFolders()
        if (!isMounted) {
          return
        }
        const auditResponse = await fetchWithSession('/api/v1/audit')
        if (auditResponse.status === 401) {
          navigate('/login', { replace: true })
          return
        }
        const auditResult = await auditResponse.json() as ApiResult
        if (!isMounted) {
          return
        }
        if (auditResponse.ok && auditResult.success && auditResult.auditLogs) {
          setAuditEvents(auditResult.auditLogs)
        } else {
          setNotice({
            type: 'error',
            message: auditResult.message || 'Security activity could not be loaded. Please refresh to try again.',
          })
        }
      } catch {
        if (isMounted) {
          setNotice({
            type: 'error',
            message: 'We could not reach SecureVault. Check your connection and try again.',
          })
        }
      } finally {
        if (isMounted) {
          setIsLoading(false)
        }
      }
    }
    void loadInitialFiles()
    return () => {
      isMounted = false
    }
  }, [loadDeletedFiles, loadDeletedFolders, loadFolders, loadOverview, navigate])

  const loadFiles = useCallback(async (): Promise<boolean> => {
    try {
      const response = await fetchWithSession('/api/v1/files')
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return false
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.files) {
        setNotice({
          type: 'error',
          message: result.message || 'Your files could not be loaded. Please try again.',
        })
        return false
      }
      setFiles(result.files)
      await loadOverview()
      return true
    } catch {
      setNotice({
        type: 'error',
        message: 'We could not reach SecureVault. Check your connection and try again.',
      })
      return false
    } finally {
      setIsLoading(false)
    }
  }, [loadOverview, navigate])

  function openFolderDialog(mode: 'create' | 'rename' | 'move', folder: VaultFolder | null = null) {
    setFolderName(folder?.name ?? '')
    setFolderDestinationId(mode === 'move' ? folder?.parentId ?? null : currentFolderId)
    setFolderDialog({ mode, folder })
    setNotice(null)
  }

  async function handleFolderDialogSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!folderDialog) return
    setIsSavingFolder(true)
    setNotice(null)
    try {
      const creating = folderDialog.mode === 'create'
      const response = await fetchWithSession(
        creating
          ? '/api/v1/files/folders'
          : `/api/v1/files/folders/${encodeURIComponent(folderDialog.folder!.id)}`,
        {
          method: creating ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            folderDialog.mode === 'create'
              ? { name: folderName, parentId: currentFolderId }
              : folderDialog.mode === 'rename'
                ? { name: folderName }
                : { parentId: folderDestinationId },
          ),
        },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({ type: 'error', message: result.message || 'The folder could not be updated.' })
        return
      }
      setFolderDialog(null)
      setNotice({ type: 'success', message: result.message || 'Folder updated.' })
      await Promise.all([loadFolders(), loadFiles()])
      void loadAuditEvents()
    } catch {
      setNotice({ type: 'error', message: 'The folder could not be updated. Check your connection.' })
    } finally {
      setIsSavingFolder(false)
    }
  }

  async function handleDeleteFolder(folder: VaultFolder) {
    if (!window.confirm(
      `Move "${folder.path}" and all of its folders and files to Recently deleted? The contents can be restored together for 30 days.`,
    )) return
    setNotice(null)
    try {
      const response = await fetchWithSession(`/api/v1/files/folders/${encodeURIComponent(folder.id)}`, {
        method: 'DELETE',
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({ type: 'error', message: result.message || 'The folder could not be deleted.' })
        return
      }
      if (getFolderBreadcrumbs(folders, currentFolderId).some((item) => item.id === folder.id)) {
        setCurrentFolderId(folder.parentId)
      }
      setNotice({ type: 'success', message: result.message || 'Folder moved to Recently deleted.' })
      await Promise.all([loadFolders(), loadFiles(), loadDeletedFiles(), loadDeletedFolders()])
      void loadAuditEvents()
    } catch {
      setNotice({ type: 'error', message: 'The folder could not be deleted. Check your connection.' })
    }
  }

  async function handleRestoreFolder(folder: DeletedFolder) {
    try {
      const response = await fetchWithSession(
        `/api/v1/files/folders/${encodeURIComponent(folder.id)}/restore`,
        { method: 'POST' },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({ type: 'error', message: result.message || 'The folder could not be restored.' })
        return
      }
      setNotice({ type: 'success', message: result.message || 'Folder restored.' })
      await Promise.all([loadFolders(), loadFiles(), loadDeletedFiles(), loadDeletedFolders()])
      void loadAuditEvents()
    } catch {
      setNotice({ type: 'error', message: 'The folder could not be restored. Check your connection.' })
    }
  }

  async function handleFileActionSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!fileAction) return
    setIsSavingFileAction(true)
    setBusyFileId(fileAction.file.id)
    setNotice(null)
    try {
      const response = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(fileAction.file.id)}/${fileAction.mode}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folderId: fileDestinationId }),
        },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        const action = fileAction.mode === 'move' ? 'moved' : 'copied'
        setNotice({ type: 'error', message: result.message || `The file could not be ${action}.` })
        return
      }
      setFileAction(null)
      const action = fileAction.mode === 'move' ? 'moved' : 'copied'
      setNotice({ type: 'success', message: result.message || `File ${action}.` })
      await Promise.all([loadFolders(), loadFiles()])
      void loadAuditEvents()
    } catch {
      setNotice({ type: 'error', message: 'The file operation failed. Check your connection.' })
    } finally {
      setIsSavingFileAction(false)
      setBusyFileId(null)
    }
  }

  const loadAuditEvents = useCallback(async (): Promise<void> => {
    try {
      const response = await fetchWithSession('/api/v1/audit')
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.auditLogs) {
        setNotice({
          type: 'error',
          message: result.message || 'Security activity could not be loaded. Please refresh to try again.',
        })
        return
      }
      setAuditEvents(result.auditLogs)
    } catch {
      setNotice({
        type: 'error',
        message: 'Security activity could not be loaded. Please check your connection and try again.',
      })
    }
  }, [navigate])

  async function handleUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) {
      return
    }
    if (file.size === 0) {
      setNotice({ type: 'error', message: 'Choose a file that is not empty.' })
      return
    }
    if (file.size > maximumUploadBytes) {
      setNotice({ type: 'error', message: 'Files must be 5 MB or smaller.' })
      return
    }

    setIsUploading(true)
    setNotice(null)
    try {
      const contentBase64 = encodeBase64(await file.arrayBuffer())
      const response = await fetchWithSession('/api/v1/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          originalName: file.name,
          mimeType: file.type || 'application/octet-stream',
          classification,
          folderId: uploadFolderId,
          tags: uploadTags.split(',').map((tag) => tag.trim()).filter(Boolean),
          contentBase64,
        }),
      })
      const result = await response.json() as ApiResult
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      if (!response.ok || !result.success) {
        setNotice({
          type: 'error',
          message: result.message || 'The file could not be uploaded.',
        })
        return
      }

      if (await loadFiles()) {
        await loadFolders()
        setNotice({
          type: 'success',
          message: result.message || (classification === 'STANDARD'
            ? 'Standard file uploaded without encryption.'
            : 'Confidential file encrypted and uploaded.'),
        })
      }
      void loadAuditEvents()
    } catch {
      setNotice({
        type: 'error',
        message: 'The file could not be uploaded. Check your connection and try again.',
      })
    } finally {
      setIsUploading(false)
    }
  }

  async function handleReplaceFile(event: ChangeEvent<HTMLInputElement>) {
    const replacement = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    const file = replaceTarget
    setReplaceTarget(null)
    if (!replacement || !file) return
    if (replacement.size === 0) {
      setNotice({ type: 'error', message: 'Choose a replacement file that is not empty.' })
      return
    }
    if (replacement.size > maximumUploadBytes) {
      setNotice({ type: 'error', message: 'Files must be 5 MB or smaller.' })
      return
    }

    setBusyFileId(file.id)
    setNotice(null)
    try {
      const response = await fetchWithSession(`/api/v1/files/${encodeURIComponent(file.id)}/versions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedCurrentVersion: file.currentVersion ?? 1,
          originalName: replacement.name,
          mimeType: replacement.type || 'application/octet-stream',
          contentBase64: encodeBase64(await replacement.arrayBuffer()),
        }),
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({ type: 'error', message: result.message || 'The new file version could not be uploaded.' })
        return
      }
      if (await loadFiles()) {
        setNotice({
          type: 'success',
          message: result.message || (file.classification === 'STANDARD'
            ? 'A new standard file version was uploaded without encryption.'
            : 'A new encrypted file version was uploaded.'),
        })
      }
      void loadAuditEvents()
    } catch {
      setNotice({ type: 'error', message: 'The new file version could not be uploaded. Check your connection.' })
    } finally {
      setBusyFileId(null)
    }
  }

  async function handleOpenVersionHistory(file: VaultFile) {
    setVersionDialogFile(file)
    setFileVersions([])
    setIsLoadingVersions(true)
    try {
      const response = await fetchWithSession(`/api/v1/files/${encodeURIComponent(file.id)}/versions`)
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.versions) {
        setNotice({ type: 'error', message: result.message || 'File version history could not be loaded.' })
        setVersionDialogFile(null)
        return
      }
      setFileVersions(result.versions)
    } catch {
      setNotice({ type: 'error', message: 'File version history could not be loaded. Check your connection.' })
      setVersionDialogFile(null)
    } finally {
      setIsLoadingVersions(false)
    }
  }

  function closeVersionHistory() {
    if (versionPreview) URL.revokeObjectURL(versionPreview.url)
    setVersionPreview(null)
    setVersionDialogFile(null)
    setFileVersions([])
  }

  async function handlePreviewVersion(
    file: VaultFile,
    version: VaultFileVersion,
    authorizationToken?: string,
  ) {
    try {
      const response = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(file.id)}/versions/${version.versionNumber}/preview`,
        { headers: authorizationToken ? { 'x-reauthentication-token': authorizationToken } : {} },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      if (response.status === 428 && !authorizationToken) {
        const action = file.classification === 'HIGHLY_CONFIDENTIAL'
          ? 'PREVIEW_HIGHLY_CONFIDENTIAL'
          : 'PREVIEW_CONFIDENTIAL'
        await requestStepUp(action, `${file.id}:${version.versionNumber}`, (token) =>
          handlePreviewVersion(file, version, token))
        return
      }
      if (!response.ok) {
        const result = await response.json() as ApiResult
        setNotice({ type: 'error', message: result.message || 'This file version could not be previewed.' })
        return
      }
      if (versionPreview) URL.revokeObjectURL(versionPreview.url)
      setVersionPreview({
        url: URL.createObjectURL(await response.blob()),
        mimeType: version.mimeType,
        versionNumber: version.versionNumber,
      })
    } catch {
      setNotice({ type: 'error', message: 'This file version could not be previewed. Check your connection.' })
    }
  }

  async function handleRestoreVersion(
    file: VaultFile,
    version: VaultFileVersion,
    authorizationToken?: string,
  ) {
    if (!authorizationToken && !window.confirm(
      `Restore version ${version.versionNumber} of "${file.originalName}"? The current version will be preserved in history.`,
    )) return
    try {
      const response = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(file.id)}/versions/${version.versionNumber}/restore`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(authorizationToken ? { 'x-reauthentication-token': authorizationToken } : {}),
          },
          body: JSON.stringify({ expectedCurrentVersion: file.currentVersion ?? 1 }),
        },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      if (response.status === 428 && !authorizationToken) {
        await requestStepUp('RESTORE_FILE_VERSION', `${file.id}:${version.versionNumber}`, (token) =>
          handleRestoreVersion(file, version, token))
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({ type: 'error', message: result.message || 'This file version could not be restored.' })
        if (response.status === 409) await handleOpenVersionHistory(file)
        return
      }
      closeVersionHistory()
      if (await loadFiles()) setNotice({ type: 'success', message: result.message || 'File version restored.' })
      void loadAuditEvents()
    } catch {
      setNotice({ type: 'error', message: 'This file version could not be restored. Check your connection.' })
    }
  }

  async function handleDownload(file: VaultFile) {
    await downloadFile(file, undefined, file.classification === 'STANDARD' ? 'original' : 'encrypted')
  }

  async function downloadFile(
    file: VaultFile,
    authorizationToken?: string,
    format: 'encrypted' | 'decrypted' | 'original' = 'encrypted',
  ): Promise<void> {
    setBusyFileId(file.id)
    setNotice(null)
    try {
      const response = await fetchWithSession(`/api/v1/files/${encodeURIComponent(file.id)}/download?format=${format}`, {
        headers: authorizationToken ? { 'x-reauthentication-token': authorizationToken } : {},
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      if (response.status === 428 && !authorizationToken) {
        const action = file.classification === 'HIGHLY_CONFIDENTIAL'
          ? 'DOWNLOAD_HIGHLY_CONFIDENTIAL'
          : 'DOWNLOAD_CONFIDENTIAL'
        await requestStepUp(action, file.id, (token) => downloadFile(file, token, format))
        return
      }
      if (!response.ok) {
        const result = await response.json() as ApiResult
        setNotice({
          type: 'error',
          message: result.message || `Could not download ${file.originalName}.`,
        })
        return
      }

      const objectUrl = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = objectUrl
      link.download = format === 'encrypted' ? `${file.originalName}.enc` : file.originalName
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
      setNotice({
        type: 'success',
        message: format === 'decrypted'
          ? `${file.originalName} downloaded in decrypted form. Keep it in a secure location.`
          : format === 'original'
            ? `${file.originalName} downloaded. Standard files are stored without encryption.`
            : `${file.originalName} downloaded as encrypted ciphertext (.enc). It cannot be opened directly.`,
      })
    } catch {
      setNotice({
        type: 'error',
        message: `Could not download ${file.originalName}. Check your connection and try again.`,
      })
    } finally {
      setBusyFileId(null)
    }
  }

  async function handleRestoreBackup(file: VaultFile) {
    if (file.access !== 'OWNER') {
      setNotice({ type: 'error', message: 'Only the file owner can restore a backup.' })
      return
    }

    setBusyFileId(file.id)
    setNotice(null)
    try {
      const backupsResponse = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(file.id)}/backups`,
      )
      if (backupsResponse.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const backupsResult = await backupsResponse.json() as ApiResult
      if (!backupsResponse.ok || !backupsResult.success || !backupsResult.backups) {
        setNotice({
          type: 'error',
          message: backupsResult.message || 'The file backup could not be loaded.',
        })
        return
      }
      const backup = backupsResult.backups[0]
      if (!backup) {
        setNotice({ type: 'error', message: 'There is no completed backup available to restore.' })
        return
      }
      if (!window.confirm(`Restore the backup from ${new Date(backup.createdAt).toLocaleString()} for "${file.originalName}"?`)) {
        return
      }

      const response = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(file.id)}/backups/${encodeURIComponent(backup.id)}/restore`,
        { method: 'POST' },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({
          type: 'error',
          message: result.message || `Could not restore ${file.originalName}.`,
        })
        return
      }
      setNotice({ type: 'success', message: result.message || 'File backup restored.' })
      await Promise.all([loadFiles(), loadFolders()])
      await loadDeletedFiles()
      void loadAuditEvents()
    } catch {
      setNotice({
        type: 'error',
        message: `Could not restore ${file.originalName}. Check your connection and try again.`,
      })
    } finally {
      setBusyFileId(null)
    }
  }

  async function handleRestoreDeletedFile(file: DeletedFile) {
    if (!file.backupId) {
      setNotice({ type: 'error', message: 'No completed backup is available for this deleted file.' })
      return
    }
    if (!window.confirm(`Restore "${file.originalName}" from its backup?`)) {
      return
    }

    setBusyFileId(file.id)
    setNotice(null)
    try {
      const response = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(file.id)}/backups/${encodeURIComponent(file.backupId)}/restore`,
        { method: 'POST' },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({
          type: 'error',
          message: result.message || `Could not restore ${file.originalName}.`,
        })
        return
      }
      setNotice({ type: 'success', message: result.message || 'Deleted file restored.' })
      await Promise.all([loadFiles(), loadFolders()])
      await loadDeletedFiles()
      void loadAuditEvents()
    } catch {
      setNotice({
        type: 'error',
        message: `Could not restore ${file.originalName}. Check your connection and try again.`,
      })
    } finally {
      setBusyFileId(null)
    }
  }

  async function handleDelete(file: VaultFile) {
    if (file.access !== 'OWNER') {
      setNotice({ type: 'error', message: 'Only the file owner can delete this file.' })
      return
    }
    if (!window.confirm(`Move "${file.originalName}" to Recently deleted? You can restore it for 30 days before its files and backups are permanently deleted.`)) {
      return
    }
    setBusyFileId(file.id)
    setNotice(null)
    try {
      const response = await fetchWithSession(`/api/v1/files/${encodeURIComponent(file.id)}`, {
        method: 'DELETE',
      })
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({
          type: 'error',
          message: result.message || `Could not delete ${file.originalName}.`,
        })
        return
      }
      setFiles((currentFiles) => currentFiles.filter((currentFile) => currentFile.id !== file.id))
      void loadDeletedFiles()
      void loadFolders()
      setNotice({ type: 'success', message: result.message || 'File deleted.' })
      void loadAuditEvents()
    } catch {
      setNotice({
        type: 'error',
        message: `Could not delete ${file.originalName}. Check your connection and try again.`,
      })
    } finally {
      setBusyFileId(null)
    }
  }

  async function handleExportData() {
    setIsExporting(true)
    setNotice(null)
    try {
      const response = await fetchWithSession('/api/v1/files/export')
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      if (!response.ok) {
        const result = await response.json() as ApiResult
        setNotice({ type: 'error', message: result.message || 'Your data export could not be created.' })
        return
      }
      const exportBlob = await response.blob()
      const downloadUrl = URL.createObjectURL(exportBlob)
      const link = document.createElement('a')
      link.href = downloadUrl
      link.download = 'securevault-data-export.json'
      document.body.append(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(downloadUrl)
      setNotice({ type: 'success', message: 'Your data export was downloaded.' })
      void loadAuditEvents()
    } catch {
      setNotice({ type: 'error', message: 'Could not reach SecureVault to export your data.' })
    } finally {
      setIsExporting(false)
    }
  }

  async function handleOpenShares(file: VaultFile) {
    setSharingFile(file)
    setShares([])
    setShareEmail('')
    setSharePermission('VIEW')
    setShareExpiry('')
    setIsLoadingShares(true)
    setNotice(null)
    try {
      const response = await fetchWithSession(`/api/v1/files/${encodeURIComponent(file.id)}/shares`)
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success || !result.shares) {
        setNotice({
          type: 'error',
          message: result.message || 'Sharing settings could not be loaded.',
        })
        setSharingFile(null)
        return
      }
      setShares(result.shares)
    } catch {
      setNotice({ type: 'error', message: 'Sharing settings could not be loaded. Check your connection.' })
      setSharingFile(null)
    } finally {
      setIsLoadingShares(false)
    }
  }

  async function handleShareSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    await submitShare()
  }

  async function submitShare(authorizationToken?: string): Promise<void> {
    if (!sharingFile) {
      return
    }
    setIsSavingShare(true)
    setNotice(null)
    try {
      const response = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(sharingFile.id)}/shares`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(authorizationToken ? { 'x-reauthentication-token': authorizationToken } : {}),
          },
          body: JSON.stringify({
            email: shareEmail,
            permission: sharePermission,
            expiresAt: shareExpiry ? new Date(shareExpiry).toISOString() : null,
          }),
        },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      if (response.status === 428 && !authorizationToken) {
        await requestStepUp('FILE_SHARE', sharingFile.id, (token) => submitShare(token))
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({
          type: 'error',
          message: result.message || 'File access could not be shared.',
        })
        return
      }
      setShareEmail('')
      setShareExpiry('')
      const refreshed = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(sharingFile.id)}/shares`,
      )
      if (refreshed.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      const refreshedResult = await refreshed.json() as ApiResult
      if (refreshed.ok && refreshedResult.success && refreshedResult.shares) {
        setShares(refreshedResult.shares)
        setNotice({ type: 'success', message: result.message || 'File access shared successfully.' })
        void loadAuditEvents()
      } else {
        setNotice({
          type: 'error',
          message: 'Access was shared, but the access list could not be refreshed.',
        })
      }
    } catch {
      setNotice({ type: 'error', message: 'File access could not be shared. Check your connection.' })
    } finally {
      setIsSavingShare(false)
    }
  }

  async function handleRevokeShare(share: FileShareGrant, authorizationToken?: string): Promise<void> {
    if (!sharingFile) {
      return
    }
    try {
      const response = await fetchWithSession(
        `/api/v1/files/${encodeURIComponent(sharingFile.id)}/shares/${encodeURIComponent(share.id)}`,
        {
          method: 'DELETE',
          headers: authorizationToken ? { 'x-reauthentication-token': authorizationToken } : {},
        },
      )
      if (response.status === 401) {
        navigate('/login', { replace: true })
        return
      }
      if (response.status === 428 && !authorizationToken) {
        await requestStepUp('FILE_SHARE', sharingFile.id, (token) => handleRevokeShare(share, token))
        return
      }
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({ type: 'error', message: result.message || 'File access could not be revoked.' })
        return
      }
      setShares((current) => current.filter((currentShare) => currentShare.id !== share.id))
      setNotice({ type: 'success', message: result.message || 'File access revoked.' })
      void loadAuditEvents()
    } catch {
      setNotice({ type: 'error', message: 'File access could not be revoked. Check your connection.' })
    }
  }

  async function handleLogout() {
    try {
      const response = await fetch('/api/v1/auth/logout', {
        method: 'POST',
        credentials: 'include',
      })
      if (!response.ok) {
        const result = await response.json() as ApiResult
        setNotice({ type: 'error', message: result.message || 'Could not sign out. Please try again.' })
        return
      }
      navigate('/login', { replace: true })
    } catch {
      setNotice({ type: 'error', message: 'Could not reach SecureVault to sign out. Please try again.' })
    }
  }

  async function handlePasswordResetRequest() {
    if (!overview?.account.email) {
      setNotice({ type: 'error', message: 'Your account email is unavailable. Sign out and sign in again.' })
      return
    }
    setIsRequestingPasswordReset(true)
    setNotice(null)
    try {
      const response = await fetchWithSession('/api/v1/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: overview.account.email }),
      })
      const result = await response.json() as ApiResult
      if (!response.ok || !result.success) {
        setNotice({ type: 'error', message: result.message || 'Password reset email could not be requested.' })
        return
      }
      setNotice({ type: 'success', message: 'If password recovery is configured, a reset link will be sent to your account email.' })
    } catch {
      setNotice({ type: 'error', message: 'Password reset could not be requested. Check your connection.' })
    } finally {
      setIsRequestingPasswordReset(false)
    }
  }

  return (
    <main className="vault-page">
      <header className="vault-header">
        <Link className="brand" to="/" aria-label="SecureVault home">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none">
              <path d="M16 3.5 27 8v7.1c0 7.1-4.7 11.7-11 14.4C9.7 26.8 5 22.2 5 15.1V8l11-4.5Z" />
              <path d="m11.7 16.1 2.8 2.8 6-6" />
            </svg>
          </span>
          <span>Secure<span className="brand-accent">Vault</span></span>
        </Link>
        <div className="vault-header-actions">
          <span className="vault-session-indicator"><span /> PRIVATE SESSION</span>
          <Link className="vault-refresh" to="/profile">Professional profile</Link>
          {overview?.account.role === 'ADMIN' && <Link className="vault-refresh" to="/admin">Admin console</Link>}
          <button className="vault-logout" type="button" onClick={handleLogout}>Sign out</button>
        </div>
      </header>

      <section className="vault-content">
        <div className="vault-heading">
          <div>
            <div className="section-kicker">SECUREVAULT PROFESSIONAL WORKSPACE</div>
            <h1>{overview?.account.profession ? workspaceNames[overview.account.profession] || 'Professional workspace' : 'Your secure workspace'}</h1>
            <p>{overview?.account.fullName ? `Welcome, ${overview.account.fullName}. ` : ''}{overview?.account.profession ? professionFileLabels[overview.account.profession] || 'Professional files' : 'Complete your profile to personalize this workspace'} are kept in your private vault.</p>
          </div>
          <div className="vault-header-actions">
            <button
              className="vault-refresh"
              type="button"
              onClick={() => void handleExportData()}
              disabled={isExporting}
            >
              {isExporting ? 'Preparing export…' : 'Export my data'}
            </button>
            <button
              className="button vault-upload-button"
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={isUploading}
            >
              {isUploading
                ? classification === 'STANDARD' ? 'Uploading…' : 'Encrypting & uploading…'
                : 'Upload a file'}
              <span aria-hidden="true">↑</span>
            </button>
            <label className="vault-upload-hint">
              File classification
              <select value={classification} onChange={(event) => {
                const value = event.target.value
                if (value === 'STANDARD' || value === 'CONFIDENTIAL' || value === 'HIGHLY_CONFIDENTIAL') {
                  setClassification(value)
                }
              }}>
                <option value="STANDARD">Standard</option>
                <option value="CONFIDENTIAL">Confidential</option>
                <option value="HIGHLY_CONFIDENTIAL">Highly confidential</option>
              </select>
            </label>
            <label className="vault-upload-hint">
              Folder
              <select
                value={uploadFolderId ?? 'root'}
                onChange={(event) => setUploadFolderId(event.target.value === 'root' ? null : event.target.value)}
                aria-label="Folder for uploaded files"
              >
                <option value="root">Vault root</option>
                {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.path}</option>)}
              </select>
            </label>
            <label className="vault-upload-hint">
              Tags
              <input
                type="text"
                maxLength={820}
                value={uploadTags}
                onChange={(event) => setUploadTags(event.target.value)}
                placeholder="Comma-separated, up to 20"
                aria-label="Tags for uploaded files"
              />
            </label>
            <span className="vault-upload-hint">Up to 5 MB per file</span>
          </div>
          <input
            ref={fileInput}
            className="vault-file-input"
            type="file"
            accept=".csv,.docx,.gif,.jpeg,.jpg,.pdf,.png,.pptx,.txt,.webp,.xlsx"
            onChange={(event) => void handleUpload(event)}
            aria-label="Choose a file to upload"
          />
          <input
            ref={versionFileInput}
            className="vault-file-input"
            type="file"
            accept=".csv,.docx,.gif,.jpeg,.jpg,.pdf,.png,.pptx,.txt,.webp,.xlsx"
            onChange={(event) => void handleReplaceFile(event)}
            aria-label="Choose replacement content for a new file version"
          />
        </div>

        <nav className="vault-professional-nav" aria-label="Workspace navigation">
          <a href="#professional-files">{professionFileLabels[overview?.account.profession || ''] || 'My files'}</a>
          <a href="#vault-activity-heading">Recent activity</a>
          <a href="#vault-account-security-heading">Security</a>
          <Link to="/profile">Profile &amp; identity status</Link>
        </nav>

        {notice && (
          <p
            className={`form-feedback form-feedback-${notice.type} vault-notice`}
            role={notice.type === 'error' ? 'alert' : 'status'}
          >
            {notice.message}
          </p>
        )}
        {overview?.account.identityVerificationStatus !== 'APPROVED' && (
          <section className="vault-identity-status" aria-label="Identity verification status">
            <div>
              <strong>Identity review: {overview?.account.identityVerificationStatus || 'PENDING'}</strong>
              <p>Basic encrypted storage remains available. Manual review is separate from your account role and does not imply regulatory compliance.</p>
            </div>
            <Link to="/profile">Review your profile</Link>
          </section>
        )}
        <section className="vault-overview" aria-label="Vault overview">
          <article className="vault-overview-card">
            <span>Files you own</span>
            <strong>{ownedFileCount ?? 'Unavailable'}</strong>
            <small>Active files in your vault</small>
          </article>
          <article className="vault-overview-card">
            <span>Shared with you</span>
            <strong>{sharedWithMeCount ?? 'Unavailable'}</strong>
            <small>Active grants on files owned by others</small>
          </article>
          <article className="vault-overview-card">
            <span>Shared by you</span>
            <strong>{overview?.sharesGiven ?? 'Unavailable'}</strong>
            <small>Active grants from files you own</small>
          </article>
          <article className="vault-overview-card">
            <span>Storage used</span>
            <strong>{storageUsed === undefined ? 'Unavailable' : formatFileSize(storageUsed)}</strong>
            <small>Includes retained file versions</small>
          </article>
          <article className="vault-overview-card">
            <span>File backups</span>
            <strong>{overview ? `${overview.backups.completed} complete` : 'Unavailable'}</strong>
            <small>{overview ? `${overview.backups.pending} pending · ${overview.backups.failed} failed` : 'Backup status unavailable'}</small>
          </article>
          <article className="vault-overview-card">
            <span>Storage quota</span>
            <strong>{overview?.storageQuotaBytes ? formatFileSize(overview.storageQuotaBytes) : overview ? 'Unlimited' : 'Unavailable'}</strong>
            <small>
              {overview?.storageQuotaBytes
                ? `${formatFileSize(overview.storageRemainingBytes ?? '0')} remaining · ${overview.storageUsagePercentage ?? 0}% used`
                : overview ? 'No capacity limit is configured' : 'Quota unavailable'}
            </small>
            {overview?.storageQuotaBytes && (
              <progress
                className="storage-quota-progress"
                max={100}
                value={overview.storageUsagePercentage ?? 0}
                aria-label={`Storage quota ${overview.storageUsagePercentage ?? 0}% used`}
              />
            )}
          </article>
        </section>
        <section className="storage-analytics" aria-labelledby="storage-analytics-heading">
          <div className="vault-list-heading">
            <div><h2 id="storage-analytics-heading">Storage analytics</h2><p>Current files and preserved versions</p></div>
          </div>
          <div className="storage-breakdowns">
            {storageBreakdowns.map(({ title, items }) => {
              const maximum = items.reduce((largest, item) => {
                const bytes = BigInt(item.bytes)
                return bytes > largest ? bytes : largest
              }, 0n)
              return (
                <section key={title} aria-label={title}>
                  <h3>{title}</h3>
                  {items.length === 0 ? <p className="vault-activity-empty">No storage data yet.</p> : (
                    <ul>
                      {items.map((item) => {
                        const percentage = maximum > 0n
                          ? Number((BigInt(item.bytes) * 100n) / maximum)
                          : 0
                        return (
                          <li key={item.label}>
                            <span>{item.label}</span>
                            <strong>{formatFileSize(item.bytes)}</strong>
                            <progress max={100} value={percentage} aria-label={`${item.label}: ${percentage}% of largest category`} />
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </section>
              )
            })}
          </div>
        </section>
        <section className="vault-folder-manager" aria-labelledby="vault-folders-heading">
          <div className="vault-list-heading">
            <h2 id="vault-folders-heading">Folders</h2>
            <button type="button" onClick={() => openFolderDialog('create')}>New folder</button>
          </div>
          <nav className="vault-folder-breadcrumbs" aria-label="Folder breadcrumbs">
            <button
              type="button"
              aria-current={currentFolderId === null ? 'page' : undefined}
              onClick={() => setCurrentFolderId(null)}
            >
              All files
            </button>
            {folderBreadcrumbs.map((folder) => (
              <span key={folder.id}>
                <span aria-hidden="true">/</span>
                <button
                  type="button"
                  aria-current={folder.id === currentFolderId ? 'page' : undefined}
                  onClick={() => setCurrentFolderId(folder.id)}
                >
                  {folder.name}
                </button>
              </span>
            ))}
          </nav>
          <div className="vault-folder-list">
            {childFolders.map((folder) => (
              <article className="vault-folder-card" key={folder.id}>
                <button
                  className="vault-folder-open"
                  type="button"
                  onClick={() => setCurrentFolderId(folder.id)}
                >
                  <strong>📁 {folder.name}</strong>
                  <small>{folder.childCount} folders · {folder.fileCount} files</small>
                </button>
                <div className="vault-folder-actions">
                  <button type="button" onClick={() => openFolderDialog('rename', folder)}>Rename</button>
                  <button type="button" onClick={() => openFolderDialog('move', folder)}>Move</button>
                  <button type="button" onClick={() => void handleDeleteFolder(folder)}>Delete</button>
                </div>
              </article>
            ))}
          </div>
          <p className="vault-folder-permissions">
            Folders are private to their owner. Sharing a file grants access to that file only, not its folder or siblings.
          </p>
        </section>
        <section className="vault-file-filters" aria-label="Advanced file search and filters">
          <label>
            <span>File name</span>
            <input
              type="search"
              value={fileSearch}
              onChange={(event) => setFileSearch(event.target.value)}
              placeholder="Search by filename..."
              aria-label="Search files by filename"
            />
          </label>
          <label>
            <span>File type group</span>
            <select value={fileTypeFilter} onChange={(event) => setFileTypeFilter(event.target.value)}>
              <option value="all">All file types</option>
              <option value="documents">Documents</option>
              <option value="images">Images</option>
              <option value="spreadsheets">Spreadsheets</option>
              <option value="other">Other files</option>
            </select>
          </label>
          <label>
            <span>Exact MIME type</span>
            <select value={fileMimeFilter} onChange={(event) => setFileMimeFilter(event.target.value)}>
              <option value="all">All MIME types</option>
              {Array.from(new Set(files.map((file) => file.mimeType))).sort().map((mimeType) => (
                <option key={mimeType} value={mimeType}>{mimeType}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Minimum size (bytes)</span>
            <input type="number" min="0" value={minimumFileSize} onChange={(event) => setMinimumFileSize(event.target.value)} />
          </label>
          <label>
            <span>Maximum size (bytes)</span>
            <input type="number" min="0" value={maximumFileSize} onChange={(event) => setMaximumFileSize(event.target.value)} />
          </label>
          <label>
            <span>Uploaded from</span>
            <input type="date" value={uploadedAfter} onChange={(event) => setUploadedAfter(event.target.value)} />
          </label>
          <label>
            <span>Uploaded through</span>
            <input type="date" value={uploadedBefore} onChange={(event) => setUploadedBefore(event.target.value)} />
          </label>
          <label>
            <span>Modified from</span>
            <input type="date" value={modifiedAfter} onChange={(event) => setModifiedAfter(event.target.value)} />
          </label>
          <label>
            <span>Modified through</span>
            <input type="date" value={modifiedBefore} onChange={(event) => setModifiedBefore(event.target.value)} />
          </label>
          <label>
            <span>Owner</span>
            <select value={ownerFilter} onChange={(event) => setOwnerFilter(event.target.value)}>
              <option value="all">All owners</option>
              {Array.from(new Map(files.map((file) => [file.ownerId, file.owner])).values())
                .sort((first, second) => first.fullName.localeCompare(second.fullName))
                .map((owner) => <option key={owner.id} value={owner.id}>{owner.fullName} ({owner.email})</option>)}
            </select>
          </label>
          <label>
            <span>Folder</span>
            <select value={folderFilter} onChange={(event) => setFolderFilter(event.target.value)}>
              <option value="all">All folders</option>
              {Array.from(new Set(files.map((file) => file.folder))).sort().map((folder) => (
                <option key={`folder-${folder}`} value={folder}>{folder || 'Unfiled'}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Tag</span>
            <select value={tagFilter} onChange={(event) => setTagFilter(event.target.value)}>
              <option value="all">All tags</option>
              {Array.from(new Set(files.flatMap((file) => file.tags))).sort().map((tag) => (
                <option key={tag} value={tag}>{tag}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Security classification</span>
            <select value={classificationFilter} onChange={(event) => setClassificationFilter(event.target.value)}>
              <option value="all">All classifications</option>
              <option value="STANDARD">Standard</option>
              <option value="CONFIDENTIAL">Confidential</option>
              <option value="HIGHLY_CONFIDENTIAL">Highly confidential</option>
            </select>
          </label>
          <label>
            <span>Sort files</span>
            <select value={fileSort} onChange={(event) => setFileSort(event.target.value as typeof fileSort)}>
              <option value="newest">Recently modified</option>
              <option value="oldest">Least recently modified</option>
              <option value="name">Name</option>
              <option value="size">Size</option>
              <option value="type">Type</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => {
              setFileSearch('')
              setFileTypeFilter('all')
              setFileMimeFilter('all')
              setFileSort('newest')
              setMinimumFileSize('')
              setMaximumFileSize('')
              setUploadedAfter('')
              setUploadedBefore('')
              setModifiedAfter('')
              setModifiedBefore('')
              setOwnerFilter('all')
              setFolderFilter('all')
              setTagFilter('all')
              setClassificationFilter('all')
            }}
          >
            Clear filters
          </button>
        </section>

        <div className="vault-list-heading">
          <h2 id="professional-files">
            {currentFolder ? `Files in ${currentFolder.name}` : professionFileLabels[overview?.account.profession || ''] || 'Your vault'}
          </h2>
          <button
            className="vault-refresh"
            type="button"
            onClick={() => {
              setIsLoading(true)
              setNotice(null)
              void (async () => {
                await Promise.all([
                  loadFiles(),
                  loadFolders(),
                  loadDeletedFiles(),
                  loadDeletedFolders(),
                  loadAuditEvents(),
                ])
              })()
            }}
            disabled={isLoading}
          >
            Refresh
          </button>
        </div>

        {isLoading ? (
          <div className="vault-empty-state" role="status">Loading your files…</div>
        ) : filteredFiles.length === 0 ? (
          <div className="vault-empty-state">
            <span className="vault-empty-icon" aria-hidden="true">＋</span>
            <h3>{files.length === 0 ? 'Your vault is ready' : 'No matching files'}</h3>
            <p>
              {files.length === 0
                ? 'Upload a file to keep it in your private space. Confidentiality determines whether it is encrypted.'
                : 'No files match your search and filters. Try adjusting or clearing them.'}
            </p>
            {files.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFileSearch('')
                  setFileTypeFilter('all')
                  setFileMimeFilter('all')
                  setFileSort('newest')
                  setMinimumFileSize('')
                  setMaximumFileSize('')
                  setUploadedAfter('')
                  setUploadedBefore('')
                  setModifiedAfter('')
                  setModifiedBefore('')
                  setOwnerFilter('all')
                  setFolderFilter('all')
                  setTagFilter('all')
                  setClassificationFilter('all')
                }}
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className="vault-file-list">
            {sortedFiles.map((file) => (
              <article className="vault-file-item" key={file.id}>
                <span className="vault-file-icon" aria-hidden="true">▤</span>
                <div className="vault-file-details">
                  <strong title={file.originalName}>{file.originalName}</strong>
                  <span>
                    {formatFileSize(file.fileSize)} · {file.access === 'OWNER' ? (file.classification === 'STANDARD' ? 'Not encrypted' : 'Encrypted') : `Shared · ${file.permission.toLowerCase()}`} · {file.classification.replaceAll('_', ' ').toLowerCase()} · {file.folder || 'Unfiled'} · {file.tags.join(', ') || 'No tags'} · Owner: {file.owner.fullName} · Modified {new Date(file.updatedAt).toLocaleDateString()}
                  </span>
                </div>
                <time dateTime={file.createdAt}>
                  {new Date(file.createdAt).toLocaleDateString()}
                </time>
                <div className="vault-file-actions">
                  {file.access === 'OWNER' || file.permission === 'DOWNLOAD' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleDownload(file)}
                        disabled={busyFileId === file.id}
                      >
                        {file.classification === 'STANDARD' ? 'Download file' : 'Download encrypted'}
                      </button>
                      {file.classification !== 'STANDARD' && (
                        <button
                          type="button"
                          onClick={() => void downloadFile(file, undefined, 'decrypted')}
                          disabled={busyFileId === file.id}
                        >
                          Download decrypted
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="vault-view-only">View only</span>
                  )}
                  {file.access === 'OWNER' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleOpenVersionHistory(file)}
                        disabled={busyFileId === file.id}
                      >
                        Versions {file.currentVersion ? `(${file.currentVersion})` : ''}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReplaceTarget(file)
                          versionFileInput.current?.click()
                        }}
                        disabled={busyFileId === file.id}
                      >
                        Upload new version
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFileDestinationId(file.folderId)
                          setFileAction({ mode: 'move', file })
                        }}
                      >
                        Move
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setFileDestinationId(file.folderId)
                          setFileAction({ mode: 'copy', file })
                        }}
                      >
                        Copy
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRestoreBackup(file)}
                        disabled={busyFileId === file.id}
                      >
                        Restore
                      </button>
                      <button type="button" onClick={() => void handleOpenShares(file)}>
                        Share
                      </button>
                      <button
                        className="vault-delete-button"
                        type="button"
                        onClick={() => void handleDelete(file)}
                        disabled={busyFileId === file.id}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}

        <section className="vault-activity" aria-labelledby="vault-trash-heading">
          <div className="vault-list-heading">
            <h2 id="vault-trash-heading">Recently deleted</h2>
          </div>
          {deletedFiles.length === 0 && deletedFolders.length === 0 ? (
            <p className="vault-activity-empty">Files can be restored for 30 days. After that, stored file data and metadata are permanently purged.</p>
          ) : (
            <div className="vault-file-list">
              {deletedFolders.map((folder) => (
                <article className="vault-file-item" key={`folder-${folder.id}`}>
                  <span className="vault-file-icon" aria-hidden="true">📁</span>
                  <div className="vault-file-details">
                    <strong title={folder.name}>{folder.name}</strong>
                    <span>
                      {folder.folderCount} folders · {folder.fileCount} files · Deleted {new Date(folder.deletedAt).toLocaleDateString()}
                    </span>
                  </div>
                  <button type="button" onClick={() => void handleRestoreFolder(folder)}>
                    Restore folder
                  </button>
                </article>
              ))}
              {deletedFiles.map((file) => (
                <article className="vault-file-item" key={file.id}>
                  <span className="vault-file-icon" aria-hidden="true">▤</span>
                  <div className="vault-file-details">
                    <strong title={file.originalName}>{file.originalName}</strong>
                    <span>
                      {formatFileSize(file.fileSize)} · Deleted {new Date(file.deletedAt).toLocaleDateString()}
                      {file.deletedByFolderId || file.folderDeleted ? ' · Part of a deleted folder' : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRestoreDeletedFile(file)}
                    disabled={!file.backupId || Boolean(file.deletedByFolderId || file.folderDeleted) || busyFileId === file.id}
                  >
                    {file.deletedByFolderId || file.folderDeleted
                      ? 'Restore folder first'
                      : file.backupId ? 'Restore' : 'No backup'}
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>

        <div className="vault-security-note">
          <span aria-hidden="true">✓</span>
          <p><strong>Classification-based storage.</strong> Standard files are stored without encryption. Confidential and highly confidential files are encrypted at rest and decrypted only for authorized downloads.</p>
        </div>
        <section className="vault-encryption-details" aria-labelledby="vault-account-security-heading">
          <div>
            <div className="section-kicker">ACCOUNT SECURITY</div>
            <h2 id="vault-account-security-heading">Security settings</h2>
          </div>
          <dl>
            <div><dt>Account</dt><dd>{overview?.account.fullName || 'Unavailable'} · {overview?.account.email || 'Unavailable'}</dd></div>
            <div><dt>Multi-factor authentication</dt><dd>Email verification code required after password</dd></div>
            <div><dt>Sign-in protection</dt><dd>A one-time code is emailed at each sign-in</dd></div>
            <div><dt>Active session management</dt><dd>Separate session listing/revocation is not available</dd></div>
          </dl>
          <button type="button" className="vault-refresh" onClick={() => void handlePasswordResetRequest()} disabled={isRequestingPasswordReset}>
            {isRequestingPasswordReset ? 'Requesting reset…' : 'Email me a password reset link'}
          </button>
          <p className="admin-note">Password changes use the existing email-verified recovery flow. Email sign-in codes depend on access to your mailbox and the configured mail service.</p>
        </section>

        <section className="vault-activity" aria-labelledby="vault-activity-heading">
          <div className="vault-list-heading">
            <h2 id="vault-activity-heading">Recent security activity</h2>
          </div>
          {auditEvents.length === 0 ? (
            <p className="vault-activity-empty">No recent security activity.</p>
          ) : (
            <ul className="vault-activity-list">
              {auditEvents.slice(0, 8).map((event) => (
                <li key={event.id}>
                  <span>
                    <strong>{event.action.replaceAll('_', ' ')}</strong>
                    {event.file && <span> · {event.file.originalName}</span>}
                  </span>
                  <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time>
                </li>
              ))}
            </ul>
          )}
        </section>
      </section>

      {folderDialog && (
        <div className="vault-dialog-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setFolderDialog(null)
        }}>
          <section className="vault-share-dialog" role="dialog" aria-modal="true" aria-labelledby="folder-dialog-heading">
            <div className="vault-share-dialog-heading">
              <div>
                <div className="section-kicker">FOLDER MANAGEMENT</div>
                <h2 id="folder-dialog-heading">
                  {folderDialog.mode === 'create' ? 'Create folder' : folderDialog.mode === 'rename' ? 'Rename folder' : 'Move folder'}
                </h2>
              </div>
              <button type="button" onClick={() => setFolderDialog(null)} aria-label="Close folder dialog">×</button>
            </div>
            <form className="vault-share-form" onSubmit={(event) => void handleFolderDialogSubmit(event)}>
              {folderDialog.mode !== 'move' ? (
                <label>
                  Folder name
                  <input
                    type="text"
                    maxLength={120}
                    value={folderName}
                    onChange={(event) => setFolderName(event.target.value)}
                    required
                  />
                </label>
              ) : (
                <label>
                  Destination parent
                  <select
                    value={folderDestinationId ?? 'root'}
                    onChange={(event) => setFolderDestinationId(event.target.value === 'root' ? null : event.target.value)}
                  >
                    <option value="root">Vault root</option>
                    {folders
                      .filter((folder) => !folderMoveExcludedIds.has(folder.id))
                      .map((folder) => <option key={folder.id} value={folder.id}>{folder.path}</option>)}
                  </select>
                </label>
              )}
              <button className="button" type="submit" disabled={isSavingFolder}>
                {isSavingFolder ? 'Saving…' : folderDialog.mode === 'create' ? 'Create folder' : folderDialog.mode === 'rename' ? 'Save name' : 'Move folder'}
              </button>
            </form>
            {notice && (
              <p className={`form-feedback form-feedback-${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>
                {notice.message}
              </p>
            )}
          </section>
        </div>
      )}
      {fileAction && (
        <div className="vault-dialog-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setFileAction(null)
        }}>
          <section className="vault-share-dialog" role="dialog" aria-modal="true" aria-labelledby="file-action-heading">
            <div className="vault-share-dialog-heading">
              <div>
                <div className="section-kicker">FILE MANAGEMENT</div>
                <h2 id="file-action-heading">{fileAction.mode === 'move' ? 'Move file' : 'Copy file'}</h2>
              </div>
              <button type="button" onClick={() => setFileAction(null)} aria-label="Close file action">×</button>
            </div>
            {fileAction.mode === 'copy' && (
              <p>{fileAction.file.classification === 'STANDARD'
                ? 'The standard copy is stored without encryption and receives its own backup.'
                : 'The copy is independently encrypted with a new initialization vector and receives its own backup.'}</p>
            )}
            <form className="vault-share-form" onSubmit={(event) => void handleFileActionSubmit(event)}>
              <label>
                Destination folder
                <select
                  value={fileDestinationId ?? 'root'}
                  onChange={(event) => setFileDestinationId(event.target.value === 'root' ? null : event.target.value)}
                >
                  <option value="root">Vault root</option>
                  {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.path}</option>)}
                </select>
              </label>
              <button className="button" type="submit" disabled={isSavingFileAction}>
                {isSavingFileAction ? 'Working…' : fileAction.mode === 'move' ? 'Move file' : 'Create copy'}
              </button>
            </form>
            {notice && (
              <p className={`form-feedback form-feedback-${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}>
                {notice.message}
              </p>
            )}
          </section>
        </div>
      )}
      {sharingFile && (
        <div className="vault-dialog-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            setSharingFile(null)
          }
        }}>
          <section
            className="vault-share-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="vault-share-heading"
          >
            <div className="vault-share-dialog-heading">
              <div>
                <div className="section-kicker">FILE ACCESS</div>
                <h2 id="vault-share-heading">Share {sharingFile.originalName}</h2>
              </div>
              <button type="button" onClick={() => setSharingFile(null)} aria-label="Close sharing settings">
                ×
              </button>
            </div>
            <form className="vault-share-form" onSubmit={(event) => void handleShareSubmit(event)}>
              <label>
                Recipient email
                <input
                  type="email"
                  value={shareEmail}
                  onChange={(event) => setShareEmail(event.target.value)}
                  autoComplete="email"
                  required
                />
              </label>
              <div className="vault-share-form-row">
                <label>
                  Permission
                  <select
                    value={sharePermission}
                    onChange={(event) => setSharePermission(event.target.value as 'VIEW' | 'DOWNLOAD')}
                  >
                    <option value="VIEW">View details</option>
                    <option value="DOWNLOAD">Download file</option>
                  </select>
                </label>
                <label>
                  Optional expiry
                  <input
                    type="datetime-local"
                    value={shareExpiry}
                    onChange={(event) => setShareExpiry(event.target.value)}
                  />
                </label>
              </div>
              <button className="button" type="submit" disabled={isSavingShare}>
                {isSavingShare ? 'Saving access…' : 'Share file'}
              </button>
            </form>
            {notice && (
              <p
                className={`form-feedback form-feedback-${notice.type} vault-share-notice`}
                role={notice.type === 'error' ? 'alert' : 'status'}
              >
                {notice.message}
              </p>
            )}
            <h3>People with access</h3>
            {isLoadingShares ? (
              <p className="vault-activity-empty">Loading access list…</p>
            ) : shares.length === 0 ? (
              <p className="vault-activity-empty">No one else has access to this file.</p>
            ) : (
              <ul className="vault-share-list">
                {shares.map((share) => (
                  <li key={share.id}>
                    <span>
                      <strong>{share.fullName || share.email}</strong>
                      <small>{share.email} · {share.permission.toLowerCase()}{share.expired ? ' · expired' : ''}</small>
                    </span>
                    <button type="button" onClick={() => void handleRevokeShare(share)}>
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
      {pendingStepUp && (
        <div className="vault-dialog-backdrop">
          <section
            className="vault-share-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="file-step-up-heading"
          >
            <div className="vault-share-dialog-heading">
              <div>
                <div className="section-kicker">IDENTITY CHECK</div>
                <h2 id="file-step-up-heading">Verify this action</h2>
              </div>
              <button type="button" onClick={() => setPendingStepUp(null)} aria-label="Close verification dialog">×</button>
            </div>
            <p>A six-digit code was sent to your account email. It is valid for five minutes.</p>
            <form className="vault-share-form" onSubmit={(event) => void verifyStepUp(event)}>
              <label>
                Email verification code
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={verificationCode}
                  onChange={(event) => setVerificationCode(event.target.value)}
                  required
                />
              </label>
              <button className="button" type="submit" disabled={verifyingStepUp || verificationCode.length !== 6}>
                {verifyingStepUp ? 'Verifying…' : 'Verify and continue'}
              </button>
            </form>
          </section>
        </div>
      )}
      {versionDialogFile && (
        <div
          className="vault-dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeVersionHistory()
          }}
        >
          <section
            className="vault-share-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="file-version-history-heading"
          >
            <div className="vault-share-dialog-heading">
              <div>
                <div className="section-kicker">FILE MANAGEMENT</div>
                <h2 id="file-version-history-heading">Version history: {versionDialogFile.originalName}</h2>
              </div>
              <button type="button" onClick={closeVersionHistory} aria-label="Close version history">×</button>
            </div>
            {isLoadingVersions ? (
              <p className="vault-activity-empty" role="status">Loading version history…</p>
            ) : fileVersions.length === 0 ? (
              <p className="vault-activity-empty">No file versions are available.</p>
            ) : (
              <ul className="vault-share-list">
                {fileVersions.map((version) => (
                  <li key={version.id ?? `current-${version.versionNumber}`}>
                    <span>
                      <strong>
                        Version {version.versionNumber}{version.current ? ' · Current' : ''}
                      </strong>
                      <small>
                        {new Date(version.createdAt).toLocaleString()} · {formatFileSize(version.fileSize)}
                        {' · '}
                        {version.createdBy?.fullName || version.createdBy?.email || 'Previous file owner'}
                      </small>
                    </span>
                    {!version.current && (
                      <span className="vault-version-actions">
                        <button
                          type="button"
                          onClick={() => void handlePreviewVersion(versionDialogFile, version)}
                          disabled={busyFileId === versionDialogFile.id}
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRestoreVersion(versionDialogFile, version)}
                          disabled={busyFileId === versionDialogFile.id}
                        >
                          Restore
                        </button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {versionPreview && (
              <section className="vault-version-preview" aria-label={`Preview of version ${versionPreview.versionNumber}`}>
                <div className="vault-share-dialog-heading">
                  <h3>Preview · Version {versionPreview.versionNumber}</h3>
                  <button
                    type="button"
                    onClick={() => {
                      URL.revokeObjectURL(versionPreview.url)
                      setVersionPreview(null)
                    }}
                    aria-label="Close version preview"
                  >
                    ×
                  </button>
                </div>
                {versionPreview.mimeType.startsWith('image/') ? (
                  <img src={versionPreview.url} alt={`Preview of version ${versionPreview.versionNumber}`} />
                ) : (
                  <iframe
                    title={`Preview of version ${versionPreview.versionNumber}`}
                    src={versionPreview.url}
                    sandbox=""
                  />
                )}
              </section>
            )}
          </section>
        </div>
      )}
    </main>
  )
}

export default FileDashboardPage
