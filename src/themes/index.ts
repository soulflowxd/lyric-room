import type { ThemeDef } from '../lib/types'
import ball from './ball'
import branches from './branches'
import classic from './classic'
import drift from './drift'
import echo from './echo'
import jets from './jets'
import karaoke from './karaoke'
import lens from './lens'
import messages from './messages'
import notifications from './notifications'
import pop from './pop'
import highlighter from './highlighter'
import sphere from './sphere'
import spotlight from './spotlight'
import stack from './stack'
import stars from './stars'
import terminal from './terminal'
import thread from './thread'
import vinyl from './vinyl'
import wall from './wall'
import book from './book'
import web from './web'
import flap from './flap'
import receipt from './receipt'
import cinema from './cinema'
import notebook from './notebook'
import typewriter from './typewriter'

export const THEMES: ThemeDef[] = [
  classic,
  stack,
  pop,
  highlighter,
  echo,
  lens,
  wall,
  book,
  drift,
  terminal,
  stars,
  messages,
  thread,
  notifications,
  branches,
  web,
  vinyl,
  karaoke,
  ball,
  sphere,
  spotlight,
  jets,
  flap,
  receipt,
  cinema,
  notebook,
  typewriter,
]

export const themeById = (id: string) => THEMES.find((t) => t.id === id) ?? THEMES[0]
