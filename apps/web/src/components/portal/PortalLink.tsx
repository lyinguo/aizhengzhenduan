import React from 'react'
import { Link } from 'react-router-dom'
import { portalLinkTarget } from '../../lib/portalNavigation'
// localized-interface-v1
import { t, useI18n } from "../../lib/i18n"


interface PortalLinkProps {
  href: string
  className?: string
  children: React.ReactNode
  ariaLabel?: string
  title?: string
  onClick?: React.MouseEventHandler<HTMLAnchorElement>
}

/** Router navigation lets the landing page scroll after its async sections mount. */
export function PortalLink({ href, className, children, ariaLabel, title, onClick }: PortalLinkProps) {
  useI18n()
  return (
    <Link to={portalLinkTarget(href)} className={className} aria-label={t(ariaLabel)} title={t(title)} onClick={onClick}>
      {t(children)}
    </Link>
  )
}
