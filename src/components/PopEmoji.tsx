import { motion, useReducedMotion } from 'motion/react'
import { EMOJI_FONT } from '../lib/emoji'

type Props = {
  char: string
  /** false = static (gallery previews): no entrance and no bob. */
  animate?: boolean
  delay?: number
  /** Size relative to the surrounding text. */
  size?: string
}

/**
 * A colour emoji that pops in beside a sung word: a bouncy spring from 0.97 with a little
 * rotation, then a gentle bob. Reduced motion gets a plain fade.
 */
export function PopEmoji({ char, animate = true, delay = 0.04, size = '0.85em' }: Props) {
  const reduce = useReducedMotion()
  const style: React.CSSProperties = {
    display: 'inline-block',
    fontFamily: EMOJI_FONT,
    fontWeight: 400,
    fontSize: size,
    lineHeight: 1,
    letterSpacing: 0,
    textShadow: 'none',
    verticalAlign: 'middle',
  }

  if (!animate) {
    return (
      <span aria-hidden style={style}>
        {char}
      </span>
    )
  }

  if (reduce) {
    return (
      <motion.span aria-hidden style={style} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15, delay }}>
        {char}
      </motion.span>
    )
  }

  return (
    <motion.span
      aria-hidden
      style={style}
      initial={{ opacity: 0, scale: 0.97, rotate: -28, y: '0.2em' }}
      animate={{ opacity: 1, scale: 1, rotate: 0, y: 0 }}
      transition={{ type: 'spring', stiffness: 520, damping: 11, mass: 0.7, delay }}
    >
      <motion.span
        style={{ display: 'inline-block' }}
        animate={{ y: ['0em', '-0.08em', '0em'], rotate: [0, 6, 0, -6, 0] }}
        transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut', delay: delay + 0.5 }}
      >
        {char}
      </motion.span>
    </motion.span>
  )
}
