import React from 'react'
import { Link } from 'react-router-dom'

interface PortalLinkProps {
  href: string
  className?: string
  children: React.ReactNode
  ariaLabel?: string
  title?: string
}

/** 门户内链接：页内锚点用原生 <a>，站内路由用 <Link>。 */
export function PortalLink({ href, className, children, ariaLabel, title }: PortalLinkProps) {
  if (href.startsWith('#')) {
    return (
      <a href={href} className={className} aria-label={ariaLabel} title={title}>
        {children}
      </a>
    )
  }
  return (
    <Link to={href} className={className} aria-label={ariaLabel} title={title}>
      {children}
    </Link>
  )
}
