import { detect } from './detect'

self.onmessage = ({ data }: MessageEvent<ImageData>) => {
  self.postMessage(detect(data)?.corners ?? null)
}
