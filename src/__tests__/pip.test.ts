import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindDocumentPictureInPictureButton, isDocumentPictureInPictureSource } from '../pip'
import { closeDocumentPictureInPictureForSource } from '../pip/documentPip'
import { supportsVideoStreamMirror, captureVideoStream } from '../pip/videoSource'
import type { PreferenceSnapshot, PreferenceStore } from '../types'

function createPreferenceStore(initial: Partial<PreferenceSnapshot> = {}): PreferenceStore {
  return {
    ready: Promise.resolve(),
    getSnapshot: () => ({
      muted: false,
      volume: 1,
      speed: 1,
      autoplayNext: false,
      userInteracted: false,
      ...initial,
    }),
    setMuted: vi.fn(),
    setVolume: vi.fn(),
    setSpeed: vi.fn(),
    setAutoplayNext: vi.fn(),
    markUserInteracted: vi.fn(),
    save: vi.fn(),
  }
}

function createMediaStream(): MediaStream {
  return {
    getTracks: () => [],
  } as unknown as MediaStream
}

function mockElementAnimate(config: { defer?: boolean } = {}): {
  calls: { element: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }[]
  finishAll: () => void
  restore: () => void
} {
  const originalDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
  const calls: { element: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }[] = []
  const finishes: (() => void)[] = []

  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value: vi.fn(function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      animationOptions?: number | KeyframeAnimationOptions,
    ) {
      calls.push({
        element: this,
        keyframes: keyframes as Keyframe[],
        options: animationOptions as KeyframeAnimationOptions,
      })

      const finished = config.defer
        ? new Promise<Animation>((resolve) => {
            finishes.push(() => {
              resolve({} as Animation)
            })
          })
        : Promise.resolve({} as Animation)

      return { finished } as unknown as Animation
    }),
  })

  return {
    calls,
    finishAll: () => {
      finishes.splice(0).forEach((finish) => {
        finish()
      })
    },
    restore: () => {
      if (originalDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'animate', originalDescriptor)
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'animate')
      }
    },
  }
}

type MockPictureInPictureWindow = Window & {
  close: ReturnType<typeof vi.fn>
  addEventListener: ReturnType<typeof vi.fn>
}

function createPictureInPictureWindow(): MockPictureInPictureWindow {
  let closed = false
  const close = vi.fn(() => {
    closed = true
  })

  return {
    document: document.implementation.createHTMLDocument('pip'),
    get closed() {
      return closed
    },
    close,
    addEventListener: vi.fn(),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  } as unknown as MockPictureInPictureWindow
}

async function flushAsyncWork(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: hidden ? 'hidden' : 'visible',
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function createTwoReelPipFixture(initialPrefs: Partial<PreferenceSnapshot> = {}): {
  button: HTMLButtonElement
  firstVideo: HTMLVideoElement
  secondVideo: HTMLVideoElement
  scrollSecondIntoView: ReturnType<typeof vi.fn>
  secondCaptureStream: ReturnType<typeof vi.fn>
  pipWindow: MockPictureInPictureWindow
  open: () => Promise<void>
  wheelNext: () => Promise<void>
  cleanup: () => void
} {
  const firstMount = document.createElement('div')
  const secondMount = document.createElement('div')
  const firstVideo = document.createElement('video')
  const secondVideo = document.createElement('video')
  const main = document.createElement('main')
  const button = document.createElement('button')
  const ac = new AbortController()
  const pipWindow = createPictureInPictureWindow()
  const firstCaptureStream = vi.fn(createMediaStream)
  const secondCaptureStream = vi.fn(createMediaStream)
  const scrollSecondIntoView = vi.fn()
  const videosWithTop: [HTMLVideoElement, number, ReturnType<typeof vi.fn>][] = [
    [firstVideo, 100, firstCaptureStream],
    [secondVideo, 500, secondCaptureStream],
  ]

  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)

  videosWithTop.forEach(([video, top, captureStream]) => {
    Object.defineProperty(video, 'offsetWidth', {
      configurable: true,
      value: 360,
    })
    Object.defineProperty(video, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top }),
    })
    Object.defineProperty(video, 'captureStream', {
      configurable: true,
      value: captureStream,
    })
  })
  Object.defineProperty(secondMount, 'scrollIntoView', {
    configurable: true,
    value: scrollSecondIntoView,
  })
  Object.defineProperty(window, 'documentPictureInPicture', {
    configurable: true,
    value: {
      requestWindow: vi.fn(() => Promise.resolve(pipWindow)),
    },
  })

  firstMount.appendChild(firstVideo)
  secondMount.appendChild(secondVideo)
  main.append(firstMount, secondMount)
  document.body.appendChild(main)

  return {
    button,
    firstVideo,
    secondVideo,
    scrollSecondIntoView,
    secondCaptureStream,
    pipWindow,
    open: async () => {
      bindDocumentPictureInPictureButton(
        firstVideo,
        button,
        createPreferenceStore(initialPrefs),
        ac.signal,
      )
      button.click()
      await flushAsyncWork()
    },
    wheelNext: async () => {
      const wheelEvent = new Event('wheel', { bubbles: true, cancelable: true })
      Object.defineProperty(wheelEvent, 'deltaY', {
        configurable: true,
        value: 120,
      })
      pipWindow.document.dispatchEvent(wheelEvent)
      await flushAsyncWork()
    },
    cleanup: () => {
      closeDocumentPictureInPictureForSource(secondVideo)
      closeDocumentPictureInPictureForSource(firstVideo)
      ac.abort()
    },
  }
}

describe('PiP video source', () => {
  it('detects captureStream support', () => {
    const video = document.createElement('video')

    expect(supportsVideoStreamMirror(video)).toBe(false)

    Object.defineProperty(video, 'captureStream', {
      configurable: true,
      value: vi.fn(),
    })

    expect(supportsVideoStreamMirror(video)).toBe(true)
  })

  it('returns null when captureStream throws', () => {
    const video = document.createElement('video')
    Object.defineProperty(video, 'captureStream', {
      configurable: true,
      value: vi.fn(() => {
        throw new Error('nope')
      }),
    })

    expect(captureVideoStream(video)).toBeNull()
  })
})

describe('bindDocumentPictureInPictureButton', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(window, 'documentPictureInPicture')
  })

  it('hides the button when Document PiP is unavailable', () => {
    const video = document.createElement('video')
    const button = document.createElement('button')
    const ac = new AbortController()

    bindDocumentPictureInPictureButton(video, button, createPreferenceStore(), ac.signal)

    expect(button.hidden).toBe(true)
  })

  it('hides the button when Document PiP exists but the video cannot be mirrored', () => {
    const video = document.createElement('video')
    const button = document.createElement('button')
    const ac = new AbortController()

    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: {
        requestWindow: vi.fn(),
      },
    })

    bindDocumentPictureInPictureButton(video, button, createPreferenceStore(), ac.signal)

    expect(button.hidden).toBe(true)
  })

  it('shows the button when Document PiP and stream mirroring are available', () => {
    const video = document.createElement('video')
    const button = document.createElement('button')
    const ac = new AbortController()

    Object.defineProperty(video, 'captureStream', {
      configurable: true,
      value: vi.fn(),
    })
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: {
        requestWindow: vi.fn(),
      },
    })

    bindDocumentPictureInPictureButton(video, button, createPreferenceStore(), ac.signal)

    expect(button.hidden).toBe(false)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(button.classList.contains('irc-control-active')).toBe(false)
  })

  it('marks the active source button while Document PiP is open', async () => {
    const video = document.createElement('video')
    const button = document.createElement('button')
    const ac = new AbortController()

    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    Object.defineProperty(video, 'captureStream', {
      configurable: true,
      value: vi.fn(createMediaStream),
    })
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: {
        requestWindow: vi.fn(() => Promise.resolve(createPictureInPictureWindow())),
      },
    })

    bindDocumentPictureInPictureButton(video, button, createPreferenceStore(), ac.signal)

    button.click()
    await flushAsyncWork()

    expect(button.classList.contains('irc-control-active')).toBe(true)
    expect(button.getAttribute('aria-pressed')).toBe('true')

    button.click()
    await flushAsyncWork()

    expect(button.classList.contains('irc-control-active')).toBe(false)
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  it('closes the requested PiP window when stream capture fails', async () => {
    const video = document.createElement('video')
    const button = document.createElement('button')
    const ac = new AbortController()
    const pipWindow = createPictureInPictureWindow()

    Object.defineProperty(video, 'captureStream', {
      configurable: true,
      value: vi.fn(() => null),
    })
    Object.defineProperty(window, 'documentPictureInPicture', {
      configurable: true,
      value: {
        requestWindow: vi.fn(() => Promise.resolve(pipWindow)),
      },
    })

    bindDocumentPictureInPictureButton(video, button, createPreferenceStore(), ac.signal)

    button.click()
    await flushAsyncWork()

    expect(pipWindow.close).toHaveBeenCalledTimes(1)
    expect(button.classList.contains('irc-control-active')).toBe(false)
    expect(button.getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps PiP controls expanded when wheel navigation changes reels', async () => {
    const { pipWindow, open, wheelNext, cleanup } = createTwoReelPipFixture()
    const animationMock = mockElementAnimate()

    try {
      await open()

      const controlsBeforeNavigation = pipWindow.document.querySelector('.irc-controls')
      controlsBeforeNavigation?.classList.add('irc-controls-visible')

      await wheelNext()

      expect(
        pipWindow.document
          .querySelector('.irc-controls')
          ?.classList.contains('irc-controls-visible'),
      ).toBe(true)
      expect(pipWindow.document.querySelector('.irc-controls')).toBe(controlsBeforeNavigation)
      expect(pipWindow.document.querySelectorAll('.irc-pip-video')).toHaveLength(1)
      expect(animationMock.calls.map((call) => call.keyframes)).toEqual([
        [{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }],
        [{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }],
      ])
      expect(animationMock.calls.map((call) => call.options.duration)).toEqual([420, 420])
    } finally {
      cleanup()
      animationMock.restore()
    }
  })

  it('hands playback to the next reel and jumps the page there on wheel navigation', async () => {
    const { firstVideo, secondVideo, scrollSecondIntoView, open, wheelNext, cleanup } =
      createTwoReelPipFixture()
    const animationMock = mockElementAnimate()
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      Object.defineProperty(this, 'paused', { configurable: true, value: true })
    })

    try {
      await open()
      Object.defineProperty(firstVideo, 'paused', { configurable: true, value: false })

      await wheelNext()

      expect(scrollSecondIntoView).toHaveBeenCalledWith({ behavior: 'instant', block: 'center' })
      expect(pause.mock.contexts).toContain(firstVideo)
      expect(pause.mock.contexts).not.toContain(secondVideo)
      expect(vi.spyOn(HTMLMediaElement.prototype, 'play').mock.contexts).toContain(secondVideo)
    } finally {
      cleanup()
      animationMock.restore()
    }
  })

  it('gives playback back to the current reel when the next one cannot be mirrored', async () => {
    const { firstVideo, secondVideo, secondCaptureStream, open, wheelNext, cleanup } =
      createTwoReelPipFixture()
    const animationMock = mockElementAnimate()
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      Object.defineProperty(this, 'paused', { configurable: true, value: true })
    })
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play')

    try {
      await open()
      Object.defineProperty(firstVideo, 'paused', { configurable: true, value: false })
      secondCaptureStream.mockReturnValue(null as unknown as MediaStream)
      play.mockClear()

      await wheelNext()

      expect(pause.mock.contexts).toContain(secondVideo)
      expect(play.mock.contexts.at(-1)).toBe(firstVideo)
    } finally {
      cleanup()
      animationMock.restore()
    }
  })

  it('keeps PiP following autoplay to the next reel', async () => {
    const { firstVideo, scrollSecondIntoView, secondCaptureStream, pipWindow, open, cleanup } =
      createTwoReelPipFixture({ autoplayNext: true })
    const animationMock = mockElementAnimate()

    try {
      await open()

      const controlsBeforeNavigation = pipWindow.document.querySelector('.irc-controls')
      controlsBeforeNavigation?.classList.add('irc-controls-visible')

      firstVideo.dispatchEvent(new Event('ended'))
      await flushAsyncWork()

      expect(scrollSecondIntoView).toHaveBeenCalledWith({
        behavior: 'instant',
        block: 'center',
      })
      expect(secondCaptureStream).toHaveBeenCalled()
      expect(
        pipWindow.document
          .querySelector('.irc-controls')
          ?.classList.contains('irc-controls-visible'),
      ).toBe(true)
      expect(pipWindow.document.querySelector('.irc-controls')).toBe(controlsBeforeNavigation)
      expect(animationMock.calls.map((call) => call.keyframes)).toEqual([
        [{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }],
        [{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }],
      ])
    } finally {
      cleanup()
      animationMock.restore()
    }
  })

  it('keeps the current reel in place when autoplay cannot capture the next PiP source', async () => {
    const { firstVideo, scrollSecondIntoView, secondCaptureStream, open, cleanup } =
      createTwoReelPipFixture({ autoplayNext: true })
    const animationMock = mockElementAnimate()

    try {
      await open()
      secondCaptureStream.mockReturnValue(null as unknown as MediaStream)

      firstVideo.dispatchEvent(new Event('ended'))
      await flushAsyncWork()

      expect(secondCaptureStream).toHaveBeenCalled()
      expect(scrollSecondIntoView).not.toHaveBeenCalled()
      expect(animationMock.calls).toHaveLength(0)
    } finally {
      cleanup()
      animationMock.restore()
    }
  })

  it('keeps source refreshes on the incoming PiP video during reel animation', async () => {
    const { secondVideo, pipWindow, open, wheelNext, cleanup } = createTwoReelPipFixture()
    const animationMock = mockElementAnimate({ defer: true })

    try {
      await open()
      await wheelNext()

      expect(animationMock.calls).toHaveLength(2)
      const [outgoingAnimation, incomingAnimation] = animationMock.calls
      if (!outgoingAnimation || !incomingAnimation) throw new Error('expected reel animations')

      const outgoingMirrorVideo = outgoingAnimation.element as HTMLVideoElement
      const incomingMirrorVideo = incomingAnimation.element as HTMLVideoElement
      const outgoingStream = outgoingMirrorVideo.srcObject

      secondVideo.dispatchEvent(new Event('loadeddata'))
      await flushAsyncWork()

      expect(outgoingMirrorVideo.srcObject).toBe(outgoingStream)
      expect(incomingMirrorVideo.srcObject).not.toBeNull()

      animationMock.finishAll()
      await flushAsyncWork()

      expect(pipWindow.document.querySelector('.irc-pip-video')).toBe(incomingMirrorVideo)
      expect(pipWindow.document.querySelectorAll('.irc-pip-video')).toHaveLength(1)
    } finally {
      animationMock.finishAll()
      await flushAsyncWork()
      cleanup()
      animationMock.restore()
    }
  })

  it('leaves the page reel alone and stops the old stream when PiP closes mid-swap', async () => {
    const { firstVideo, secondVideo, open, wheelNext, cleanup } = createTwoReelPipFixture()
    const animationMock = mockElementAnimate({ defer: true })
    const stopFirstTrack = vi.fn()
    Object.defineProperty(firstVideo, 'captureStream', {
      configurable: true,
      value: () =>
        ({
          getTracks: () => [{ stop: stopFirstTrack, addEventListener: vi.fn() }],
        }) as unknown as MediaStream,
    })

    try {
      await open()
      await wheelNext()
      expect(animationMock.calls).toHaveLength(2)

      closeDocumentPictureInPictureForSource(secondVideo)
      const addListener = vi.spyOn(secondVideo, 'addEventListener')
      animationMock.finishAll()
      await flushAsyncWork()

      expect(addListener).not.toHaveBeenCalled()
      expect(stopFirstTrack).toHaveBeenCalled()
    } finally {
      animationMock.finishAll()
      await flushAsyncWork()
      cleanup()
      animationMock.restore()
    }
  })

  it('keeps the controls on the newest source when a swap overtakes a running slide', async () => {
    const { button, firstVideo, secondVideo, pipWindow, open, wheelNext, cleanup } =
      createTwoReelPipFixture()
    const animationMock = mockElementAnimate({ defer: true })

    try {
      await open()
      await wheelNext()
      expect(animationMock.calls).toHaveLength(2)

      // Switching PiP back to the first reel from its own button finishes before the slide does.
      button.click()
      await flushAsyncWork()
      expect(isDocumentPictureInPictureSource(firstVideo)).toBe(true)

      const addListener = vi.spyOn(secondVideo, 'addEventListener')
      animationMock.finishAll()
      await flushAsyncWork()

      expect(addListener).not.toHaveBeenCalled()
      expect(isDocumentPictureInPictureSource(firstVideo)).toBe(true)
      const mirrors = pipWindow.document.querySelectorAll<HTMLVideoElement>('.irc-pip-video')
      expect(mirrors).toHaveLength(1)
      expect(mirrors[0]?.style.transform).toBe('')
    } finally {
      animationMock.finishAll()
      await flushAsyncWork()
      cleanup()
      animationMock.restore()
    }
  })

  describe('manual scroll follows the active reel', () => {
    function markPlaying(video: HTMLVideoElement, paused: boolean): void {
      Object.defineProperty(video, 'paused', { configurable: true, value: paused })
    }

    function dispatchPlay(video: HTMLVideoElement): void {
      video.dispatchEvent(new Event('play'))
    }

    async function advanceDebounce(ms = 200): Promise<void> {
      await vi.advanceTimersByTimeAsync(ms)
      await flushAsyncWork()
    }

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
    })

    afterEach(() => {
      vi.useRealTimers()
      setDocumentHidden(false)
    })

    it('coalesces a fast scroll across multiple reels into a single swap', async () => {
      const { firstVideo, secondVideo, secondCaptureStream, open, cleanup } =
        createTwoReelPipFixture()
      const animationMock = mockElementAnimate()

      try {
        await open()
        markPlaying(firstVideo, true)
        markPlaying(secondVideo, false)

        // Burst of three plays within the debounce window — only the last
        // (secondVideo, still playing) should drive the swap.
        dispatchPlay(secondVideo)
        markPlaying(secondVideo, true)
        dispatchPlay(firstVideo)
        markPlaying(secondVideo, false)
        dispatchPlay(secondVideo)
        await advanceDebounce()

        expect(secondCaptureStream).toHaveBeenCalledTimes(1)
        // Two animate() calls per swap (outgoing + incoming), so a single
        // swap means exactly two calls.
        expect(animationMock.calls).toHaveLength(2)
      } finally {
        cleanup()
        animationMock.restore()
      }
    })

    it('animates "previous" when the new active reel is above the current one', async () => {
      const { firstVideo, secondVideo, cleanup } = createTwoReelPipFixture()
      const animationMock = mockElementAnimate()
      const button = document.createElement('button')
      const ac = new AbortController()

      try {
        // Open PiP starting on the *second* (lower) reel so we can scroll up.
        bindDocumentPictureInPictureButton(secondVideo, button, createPreferenceStore(), ac.signal)
        button.click()
        await flushAsyncWork()

        markPlaying(secondVideo, true)
        markPlaying(firstVideo, false)
        dispatchPlay(firstVideo)
        await advanceDebounce()

        expect(animationMock.calls.map((call) => call.keyframes)).toEqual([
          [{ transform: 'translateY(0)' }, { transform: 'translateY(100%)' }],
          [{ transform: 'translateY(-100%)' }, { transform: 'translateY(0)' }],
        ])
      } finally {
        ac.abort()
        cleanup()
        animationMock.restore()
      }
    })

    it('does not swap while the document is hidden (e.g. minimized window)', async () => {
      const { firstVideo, secondVideo, secondCaptureStream, open, cleanup } =
        createTwoReelPipFixture()
      const animationMock = mockElementAnimate()

      try {
        await open()
        markPlaying(firstVideo, true)
        markPlaying(secondVideo, false)

        // Tab goes hidden (minimize). A spurious `play` event should not
        // drive a swap, and any pending swap queued just before going
        // hidden should be dropped.
        dispatchPlay(secondVideo)
        setDocumentHidden(true)
        dispatchPlay(secondVideo)
        await advanceDebounce()

        expect(secondCaptureStream).not.toHaveBeenCalled()
        expect(animationMock.calls).toHaveLength(0)

        // Restoring the window allows future scrolls to swap normally.
        setDocumentHidden(false)
        dispatchPlay(secondVideo)
        await advanceDebounce()

        expect(secondCaptureStream).toHaveBeenCalledTimes(1)
      } finally {
        cleanup()
        animationMock.restore()
      }
    })

    it('ignores play events on videos outside the Instagram reel surface', async () => {
      const { secondCaptureStream, open, cleanup } = createTwoReelPipFixture()
      const animationMock = mockElementAnimate()
      const strayVideo = document.createElement('video')
      Object.defineProperty(strayVideo, 'offsetWidth', { configurable: true, value: 360 })
      // Not appended under <main>, so isInstagramVideoCandidate returns false.
      document.body.appendChild(strayVideo)

      try {
        await open()
        markPlaying(strayVideo, false)
        const initialCaptureCalls = secondCaptureStream.mock.calls.length

        dispatchPlay(strayVideo)
        await advanceDebounce()

        expect(secondCaptureStream.mock.calls.length).toBe(initialCaptureCalls)
        expect(animationMock.calls).toHaveLength(0)
      } finally {
        strayVideo.remove()
        cleanup()
        animationMock.restore()
      }
    })
  })
})
