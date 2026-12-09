const MIN_VIDEO_WIDTH = 200
export type ReelNavigationDirection = 'previous' | 'next'

function isInPrimaryInstagramSurface(video: HTMLVideoElement): boolean {
  if (video.closest('main, [role="dialog"], [aria-modal="true"]')) return true

  for (const child of document.body.children) {
    if (child !== video && child.contains(video) && (child as HTMLElement).offsetWidth > 300) {
      return true
    }
  }

  return false
}

function isPlayableMediaSurface(video: HTMLVideoElement): boolean {
  return video.offsetWidth > MIN_VIDEO_WIDTH
}

export function isInstagramVideoCandidate(video: HTMLVideoElement): boolean {
  return isInPrimaryInstagramSurface(video) && isPlayableMediaSurface(video)
}

export function findInstagramVideos(root: ParentNode = document): HTMLVideoElement[] {
  return [...root.querySelectorAll('video')].filter(isInstagramVideoCandidate)
}

function findInstagramVideosInNode(node: Node): HTMLVideoElement[] {
  if (!(node instanceof Element)) return []

  const videos =
    node instanceof HTMLVideoElement
      ? [node]
      : [...node.querySelectorAll<HTMLVideoElement>('video')]

  return videos.filter(isInstagramVideoCandidate)
}

function findAddedInstagramVideos(mutations: MutationRecord[]): HTMLVideoElement[] {
  const videos = new Set<HTMLVideoElement>()

  for (const mutation of mutations) {
    for (const node of mutation.addedNodes) {
      findInstagramVideosInNode(node).forEach((video) => {
        videos.add(video)
      })
    }
  }

  return [...videos]
}

export function resolveInstagramMount(video: HTMLVideoElement): HTMLElement | null {
  return video.parentElement
}

const REEL_RECT_TOLERANCE = 0.5

export function resolveInstagramEventRoot(video: HTMLVideoElement): HTMLElement | null {
  const direct = video.parentElement
  if (!direct) return null
  const videoRect = video.getBoundingClientRect()
  if (videoRect.width <= 0 || videoRect.height <= 0) return direct

  let mount: HTMLElement = direct
  let cursor: HTMLElement | null = direct.parentElement
  while (cursor) {
    const rect = cursor.getBoundingClientRect()
    if (
      Math.abs(rect.width - videoRect.width) > REEL_RECT_TOLERANCE ||
      Math.abs(rect.height - videoRect.height) > REEL_RECT_TOLERANCE ||
      Math.abs(rect.left - videoRect.left) > REEL_RECT_TOLERANCE ||
      Math.abs(rect.top - videoRect.top) > REEL_RECT_TOLERANCE
    ) {
      break
    }
    mount = cursor
    cursor = cursor.parentElement
  }
  return mount
}

function resolveNavigationScope(video: HTMLVideoElement): ParentNode {
  return video.closest('[role="dialog"]') ?? video.closest('main') ?? document
}

export function findAdjacentInstagramReel(
  video: HTMLVideoElement,
  direction: ReelNavigationDirection,
): HTMLVideoElement | null {
  const videos = findInstagramVideos(resolveNavigationScope(video)).sort(
    (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
  )
  const currentIndex = videos.indexOf(video)
  if (currentIndex === -1) return null

  const offset = direction === 'next' ? 1 : -1
  return videos[currentIndex + offset] ?? null
}

export function scrollToAdjacentInstagramReel(
  video: HTMLVideoElement,
  direction: ReelNavigationDirection,
  behavior?: ScrollBehavior,
): HTMLVideoElement | null {
  const targetVideo = findAdjacentInstagramReel(video, direction)
  if (!targetVideo) return null

  scrollInstagramReelIntoView(targetVideo, behavior)
  return targetVideo
}

// Firefox doesn't advance smooth scrolls in a background tab, so IG would never see the next reel
// arrive and would keep the previous one as its active reel.
export function scrollInstagramReelIntoView(
  video: HTMLVideoElement,
  behavior: ScrollBehavior = document.hidden ? 'instant' : 'smooth',
): void {
  const target = resolveInstagramMount(video) ?? video
  target.scrollIntoView({ behavior, block: 'center' })
}

interface StartInstagramIntegrationOptions {
  onVideoFound: (video: HTMLVideoElement, mount: HTMLElement) => void
  onVideosRemoved: (mutations: MutationRecord[]) => void
}

export function startInstagramIntegration({
  onVideoFound,
  onVideosRemoved,
}: StartInstagramIntegrationOptions): MutationObserver {
  const injectVideos = (videos: HTMLVideoElement[]): void => {
    videos.forEach((video) => {
      const mount = resolveInstagramMount(video)
      if (mount) onVideoFound(video, mount)
    })
  }

  const injectDetectedVideos = (): void => {
    injectVideos(findInstagramVideos())
  }

  let mutationPending = false
  let pendingMutations: MutationRecord[] = []
  const observer = new MutationObserver((mutations) => {
    pendingMutations.push(...mutations)
    if (mutationPending) return

    mutationPending = true
    requestAnimationFrame(() => {
      const mutationsToProcess = pendingMutations
      pendingMutations = []
      mutationPending = false
      onVideosRemoved(mutationsToProcess)
      injectVideos(findAddedInstagramVideos(mutationsToProcess))
    })
  })

  observer.observe(document.body, { childList: true, subtree: true })
  injectDetectedVideos()

  return observer
}
