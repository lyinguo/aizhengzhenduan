import React from 'react'
import { Link } from 'react-router-dom'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


interface PortalLinkProps {
  href: string
  className?: string
  children: React.ReactNode
  ariaLabel?: string
  title?: string
}

/** 门户内链接：页内锚点用原生 <a>，站内路由用 <Link>。 */
export function PortalLink({ href, className, children, ariaLabel, title }: PortalLinkProps) {
  useI18n()
  if (href.startsWith('#')) {
    return (
      <a href={href} className={className} aria-label={t(ariaLabel)} title={t(title)}>
        {t(children)}
      </a>
    )
  }
  return (
    <Link to={href} className={className} aria-label={t(ariaLabel)} title={t(title)}>
      {t(children)}
    </Link>
  )
}
