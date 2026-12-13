import { useEffect, useRef, type ImgHTMLAttributes } from 'react'
import { thumbnailCache } from '../lib/pageCache'

type Props = ImgHTMLAttributes<HTMLImageElement> & { src: string }

/** Share the JPEG between the slide list and minimap. Keep hidden rows lazy. */
export default function CachedThumbnail({src, loading, ...props}: Props) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const image = ref.current
    if (!image) return
    let active = true
    let objectUrl: string | undefined
    let observer: IntersectionObserver | undefined
    const start = () => {
      observer?.disconnect()
      thumbnailCache.load(src, async () => {
        const response = await fetch(src)
        if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
          throw new Error('Thumbnail unavailable')
        }
        return response.blob()
      }, blob => blob.size).then(blob => {
        if (!active) return
        objectUrl = URL.createObjectURL(blob)
        image.src = objectUrl
      }).catch(() => {
        if (active) image.src = src
      })
    }
    if (loading === 'lazy' && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) start()
      }, {rootMargin: '160px'})
      observer.observe(image)
    } else start()
    return () => {
      active = false
      observer?.disconnect()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [src, loading])
  return <img key={src} ref={ref} loading={loading} {...props} />
}
