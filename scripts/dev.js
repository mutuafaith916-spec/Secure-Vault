const { spawn } = require('node:child_process')
const { networkInterfaces } = require('node:os')
const path = require('node:path')

const projectRoot = path.resolve(__dirname, '..')
const frontendPort = 5179
const privateAddressRanges = [
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
]
const lanAddress = Object.values(networkInterfaces())
  .flatMap((interfaces) => interfaces ?? [])
  .find((address) =>
    address.family === 'IPv4' &&
    !address.internal &&
    privateAddressRanges.some((range) => range.test(address.address)),
  )?.address
const frontendUrl = process.env.FRONTEND_URL ||
  (lanAddress ? `http://${lanAddress}:${frontendPort}` : `http://localhost:${frontendPort}`)
const localFrontendUrl = `http://localhost:${frontendPort}`
const npmCommand = process.platform === 'win32'
  ? process.env.ComSpec || 'cmd.exe'
  : 'npm'
const npmArguments = process.platform === 'win32'
  ? ['/d', '/s', '/c', 'npm.cmd run dev']
  : ['run', 'dev']
const processes = []
let stopping = false

function stopAll() {
  if (stopping) return
  stopping = true
  for (const child of processes) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
  }
}

function startService(name, cwd, environment = {}) {
  const child = spawn(npmCommand, npmArguments, {
    cwd,
    env: { ...process.env, ...environment },
    stdio: 'inherit',
  })
  processes.push(child)

  child.on('error', (error) => {
    console.error(`Could not start ${name}:`, error.message)
    stopAll()
    process.exitCode = 1
  })

  child.on('exit', (code, signal) => {
    if (stopping) return
    if (code !== 0 && code !== null) {
      console.error(`${name} exited with code ${code}.`)
      stopAll()
      process.exitCode = code
    } else if (signal) {
      console.error(`${name} stopped unexpectedly (${signal}).`)
      stopAll()
      process.exitCode = 1
    }
  })
}

function openBrowser(url) {
  const command = process.platform === 'win32'
    ? process.env.ComSpec || 'cmd.exe'
    : process.platform === 'darwin'
      ? 'open'
      : 'xdg-open'
  const argumentsList = process.platform === 'win32'
    ? ['/d', '/s', '/c', `start "" "${url}"`]
    : [url]
  const browser = spawn(command, argumentsList, {
    stdio: 'ignore',
    windowsHide: true,
  })
  browser.unref()
  browser.on('error', (error) => {
    console.error(`Could not open the SecureVault page: ${error.message}`)
  })
}

async function waitForFrontend() {
  const deadline = Date.now() + 60_000
  while (!stopping && Date.now() < deadline) {
    try {
      const response = await fetch(frontendUrl, { signal: AbortSignal.timeout(1500) })
      if (response.ok && (await response.text()).includes('<title>SecureVault')) {
        openBrowser(localFrontendUrl)
        return
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
  if (!stopping) {
    console.error('The frontend did not become ready within 60 seconds.')
  }
}

async function isFrontendReady(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) })
    return response.ok && (await response.text()).includes('<title>SecureVault')
  } catch {
    return false
  }
}

async function isBackendReady() {
  try {
    const response = await fetch('http://localhost:3000/api/v1/health', {
      signal: AbortSignal.timeout(1500),
    })
    const result = await response.json()
    return response.ok && result.success && result.data?.api === 'healthy'
  } catch {
    return false
  }
}

process.on('SIGINT', stopAll)
process.on('SIGTERM', stopAll)

async function main() {
  if (!lanAddress && !process.env.FRONTEND_URL) {
    console.warn('No private LAN IPv4 address was detected; email links will use localhost.')
  } else {
    console.log(`Phone verification links will use ${frontendUrl}.`)
  }

  if (await isBackendReady()) {
    console.log('Backend is already responding on http://localhost:3000; reusing it.')
    console.warn('Restart the existing backend after changing FRONTEND_URL so new verification emails use the phone URL.')
  } else {
    startService('backend', path.join(projectRoot, 'backend'), { FRONTEND_URL: frontendUrl })
  }
  if (await isFrontendReady(frontendUrl)) {
    console.log(`Frontend is already responding on ${localFrontendUrl}; reusing it.`)
    openBrowser(localFrontendUrl)
  } else if (await isFrontendReady(localFrontendUrl)) {
    console.error(
      'An older frontend server is using port 5179 but is not reachable over Wi-Fi. ' +
      'Stop that server in its terminal, then run npm run dev again.',
    )
    process.exitCode = 1
  } else {
    startService('frontend', path.join(projectRoot, 'frontend'))
    void waitForFrontend()
  }
}

void main()
