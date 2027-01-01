import type { Component } from 'svelte';
import type { IconWeight } from 'phosphor-svelte';
import AppleLogoIcon from 'phosphor-svelte/lib/AppleLogoIcon';
import AlienIcon from 'phosphor-svelte/lib/AlienIcon';
import ArchiveIcon from 'phosphor-svelte/lib/ArchiveIcon';
import ArrowBendUpLeftIcon from 'phosphor-svelte/lib/ArrowBendUpLeftIcon';
import ArrowClockwiseIcon from 'phosphor-svelte/lib/ArrowClockwiseIcon';
import ArrowCounterClockwiseIcon from 'phosphor-svelte/lib/ArrowCounterClockwiseIcon';
import ArrowDownIcon from 'phosphor-svelte/lib/ArrowDownIcon';
import ArrowLeftIcon from 'phosphor-svelte/lib/ArrowLeftIcon';
import ArrowRightIcon from 'phosphor-svelte/lib/ArrowRightIcon';
import ArrowSquareOutIcon from 'phosphor-svelte/lib/ArrowSquareOutIcon';
import ArrowUDownLeftIcon from 'phosphor-svelte/lib/ArrowUDownLeftIcon';
import ArrowUpIcon from 'phosphor-svelte/lib/ArrowUpIcon';
import ArrowsClockwiseIcon from 'phosphor-svelte/lib/ArrowsClockwiseIcon';
import ArrowsInIcon from 'phosphor-svelte/lib/ArrowsInIcon';
import ArrowsInLineVerticalIcon from 'phosphor-svelte/lib/ArrowsInLineVerticalIcon';
import ArrowsLeftRightIcon from 'phosphor-svelte/lib/ArrowsLeftRightIcon';
import ArrowsOutIcon from 'phosphor-svelte/lib/ArrowsOutIcon';
import ArrowsOutLineHorizontalIcon from 'phosphor-svelte/lib/ArrowsOutLineHorizontalIcon';
import ArrowsOutLineVerticalIcon from 'phosphor-svelte/lib/ArrowsOutLineVerticalIcon';
import AsteriskIcon from 'phosphor-svelte/lib/AsteriskIcon';
import AtIcon from 'phosphor-svelte/lib/AtIcon';
import BellIcon from 'phosphor-svelte/lib/BellIcon';
import BellSlashIcon from 'phosphor-svelte/lib/BellSlashIcon';
import BookIcon from 'phosphor-svelte/lib/BookIcon';
import BookOpenIcon from 'phosphor-svelte/lib/BookOpenIcon';
import BrainIcon from 'phosphor-svelte/lib/BrainIcon';
import BrowserIcon from 'phosphor-svelte/lib/BrowserIcon';
import BugIcon from 'phosphor-svelte/lib/BugIcon';
import CakeIcon from 'phosphor-svelte/lib/CakeIcon';
import CatIcon from 'phosphor-svelte/lib/CatIcon';
import CalendarIcon from 'phosphor-svelte/lib/CalendarIcon';
import CameraIcon from 'phosphor-svelte/lib/CameraIcon';
import CaretDownIcon from 'phosphor-svelte/lib/CaretDownIcon';
import CaretLeftIcon from 'phosphor-svelte/lib/CaretLeftIcon';
import CaretRightIcon from 'phosphor-svelte/lib/CaretRightIcon';
import CaretUpIcon from 'phosphor-svelte/lib/CaretUpIcon';
import ChalkboardTeacherIcon from 'phosphor-svelte/lib/ChalkboardTeacherIcon';
import ChartBarIcon from 'phosphor-svelte/lib/ChartBarIcon';
import ChartLineUpIcon from 'phosphor-svelte/lib/ChartLineUpIcon';
import ChatDotsIcon from 'phosphor-svelte/lib/ChatDotsIcon';
import ChatIcon from 'phosphor-svelte/lib/ChatIcon';
import ChatSlashIcon from 'phosphor-svelte/lib/ChatSlashIcon';
import ChatsIcon from 'phosphor-svelte/lib/ChatsIcon';
import CheckCircleIcon from 'phosphor-svelte/lib/CheckCircleIcon';
import CheckIcon from 'phosphor-svelte/lib/CheckIcon';
import CheckSquareIcon from 'phosphor-svelte/lib/CheckSquareIcon';
import CircleHalfIcon from 'phosphor-svelte/lib/CircleHalfIcon';
import CircleIcon from 'phosphor-svelte/lib/CircleIcon';
import ClipboardIcon from 'phosphor-svelte/lib/ClipboardIcon';
import ClipboardTextIcon from 'phosphor-svelte/lib/ClipboardTextIcon';
import ClockCounterClockwiseIcon from 'phosphor-svelte/lib/ClockCounterClockwiseIcon';
import ClockIcon from 'phosphor-svelte/lib/ClockIcon';
import CloudArrowUpIcon from 'phosphor-svelte/lib/CloudArrowUpIcon';
import CloudIcon from 'phosphor-svelte/lib/CloudIcon';
import CoffeeIcon from 'phosphor-svelte/lib/CoffeeIcon';
import CodeIcon from 'phosphor-svelte/lib/CodeIcon';
import ColumnsIcon from 'phosphor-svelte/lib/ColumnsIcon';
import CopyIcon from 'phosphor-svelte/lib/CopyIcon';
import CopySimpleIcon from 'phosphor-svelte/lib/CopySimpleIcon';
import CornersInIcon from 'phosphor-svelte/lib/CornersInIcon';
import CornersOutIcon from 'phosphor-svelte/lib/CornersOutIcon';
import CrosshairIcon from 'phosphor-svelte/lib/CrosshairIcon';
import CubeIcon from 'phosphor-svelte/lib/CubeIcon';
import CursorClickIcon from 'phosphor-svelte/lib/CursorClickIcon';
import CursorTextIcon from 'phosphor-svelte/lib/CursorTextIcon';
import HandIcon from 'phosphor-svelte/lib/HandIcon';
import DatabaseIcon from 'phosphor-svelte/lib/DatabaseIcon';
import DesktopIcon from 'phosphor-svelte/lib/DesktopIcon';
import DogIcon from 'phosphor-svelte/lib/DogIcon';
import DotsSixIcon from 'phosphor-svelte/lib/DotsSixIcon';
import DotsThreeIcon from 'phosphor-svelte/lib/DotsThreeIcon';
import DotsThreeVerticalIcon from 'phosphor-svelte/lib/DotsThreeVerticalIcon';
import DownloadSimpleIcon from 'phosphor-svelte/lib/DownloadSimpleIcon';
import EnvelopeIcon from 'phosphor-svelte/lib/EnvelopeIcon';
import EyeIcon from 'phosphor-svelte/lib/EyeIcon';
import EyeSlashIcon from 'phosphor-svelte/lib/EyeSlashIcon';
import FileCodeIcon from 'phosphor-svelte/lib/FileCodeIcon';
import FileIcon from 'phosphor-svelte/lib/FileIcon';
import FileMinusIcon from 'phosphor-svelte/lib/FileMinusIcon';
import FilePlusIcon from 'phosphor-svelte/lib/FilePlusIcon';
import FileTextIcon from 'phosphor-svelte/lib/FileTextIcon';
import FileXIcon from 'phosphor-svelte/lib/FileXIcon';
import FlagIcon from 'phosphor-svelte/lib/FlagIcon';
import FlaskIcon from 'phosphor-svelte/lib/FlaskIcon';
import FloppyDiskIcon from 'phosphor-svelte/lib/FloppyDiskIcon';
import FolderIcon from './FolderIcon.svelte';
import FolderOpenIcon from 'phosphor-svelte/lib/FolderOpenIcon';
import FolderPlusIcon from 'phosphor-svelte/lib/FolderPlusIcon';
import FoldersIcon from 'phosphor-svelte/lib/FoldersIcon';
import FunnelIcon from 'phosphor-svelte/lib/FunnelIcon';
import GaugeIcon from 'phosphor-svelte/lib/GaugeIcon';
import GearIcon from 'phosphor-svelte/lib/GearIcon';
import GitBranchIcon from 'phosphor-svelte/lib/GitBranchIcon';
import GitCommitIcon from 'phosphor-svelte/lib/GitCommitIcon';
import GitDiffIcon from 'phosphor-svelte/lib/GitDiffIcon';
import GitForkIcon from 'phosphor-svelte/lib/GitForkIcon';
import GitMergeIcon from 'phosphor-svelte/lib/GitMergeIcon';
import GithubMarkIcon from './GithubMarkIcon.svelte';
import GitlabLogoIcon from 'phosphor-svelte/lib/GitlabLogoIcon';
import GitPullRequestIcon from 'phosphor-svelte/lib/GitPullRequestIcon';
import GlobeIcon from './GlobeIcon.svelte';
import GhostIcon from 'phosphor-svelte/lib/GhostIcon';
import GameControllerIcon from 'phosphor-svelte/lib/GameControllerIcon';
import HammerIcon from 'phosphor-svelte/lib/HammerIcon';
import HardDriveIcon from 'phosphor-svelte/lib/HardDriveIcon';
import HardDrivesIcon from 'phosphor-svelte/lib/HardDrivesIcon';
import HouseIcon from 'phosphor-svelte/lib/HouseIcon';
import HourglassIcon from 'phosphor-svelte/lib/HourglassIcon';
import ImageIcon from 'phosphor-svelte/lib/ImageIcon';
import InfoIcon from 'phosphor-svelte/lib/InfoIcon';
import KeyIcon from 'phosphor-svelte/lib/KeyIcon';
import KeyboardIcon from 'phosphor-svelte/lib/KeyboardIcon';
import LaptopIcon from 'phosphor-svelte/lib/LaptopIcon';
import LightbulbIcon from 'phosphor-svelte/lib/LightbulbIcon';
import LightningIcon from 'phosphor-svelte/lib/LightningIcon';
import LinkBreakIcon from 'phosphor-svelte/lib/LinkBreakIcon';
import LinkIcon from 'phosphor-svelte/lib/LinkIcon';
import ListChecksIcon from 'phosphor-svelte/lib/ListChecksIcon';
import ListIcon from 'phosphor-svelte/lib/ListIcon';
import ListNumbersIcon from 'phosphor-svelte/lib/ListNumbersIcon';
import LockIcon from 'phosphor-svelte/lib/LockIcon';
import LockOpenIcon from 'phosphor-svelte/lib/LockOpenIcon';
import MagicWandIcon from 'phosphor-svelte/lib/MagicWandIcon';
import MagnifyingGlassIcon from 'phosphor-svelte/lib/MagnifyingGlassIcon';
import MagnifyingGlassMinusIcon from 'phosphor-svelte/lib/MagnifyingGlassMinusIcon';
import MagnifyingGlassPlusIcon from 'phosphor-svelte/lib/MagnifyingGlassPlusIcon';
import DeviceMobileIcon from 'phosphor-svelte/lib/DeviceMobileIcon';
import MicrophoneIcon from 'phosphor-svelte/lib/MicrophoneIcon';
import MinusIcon from 'phosphor-svelte/lib/MinusIcon';
import MoonIcon from 'phosphor-svelte/lib/MoonIcon';
import NoteIcon from 'phosphor-svelte/lib/NoteIcon';
import NotePencilIcon from 'phosphor-svelte/lib/NotePencilIcon';
import PackageIcon from 'phosphor-svelte/lib/PackageIcon';
import PaletteIcon from 'phosphor-svelte/lib/PaletteIcon';
import PaperclipIcon from 'phosphor-svelte/lib/PaperclipIcon';
import PaperPlaneTiltIcon from 'phosphor-svelte/lib/PaperPlaneTiltIcon';
import PauseIcon from 'phosphor-svelte/lib/PauseIcon';
import PenIcon from 'phosphor-svelte/lib/PenIcon';
import PenNibIcon from 'phosphor-svelte/lib/PenNibIcon';
import PlanetIcon from 'phosphor-svelte/lib/PlanetIcon';
import PottedPlantIcon from 'phosphor-svelte/lib/PottedPlantIcon';
import PencilSimpleIcon from 'phosphor-svelte/lib/PencilSimpleIcon';
import PersonSimpleRunIcon from 'phosphor-svelte/lib/PersonSimpleRunIcon';
import PlayIcon from 'phosphor-svelte/lib/PlayIcon';
import PlugIcon from 'phosphor-svelte/lib/PlugIcon';
import PlusCircleIcon from 'phosphor-svelte/lib/PlusCircleIcon';
import PlusIcon from 'phosphor-svelte/lib/PlusIcon';
import PlusMinusIcon from 'phosphor-svelte/lib/PlusMinusIcon';
import PrinterIcon from 'phosphor-svelte/lib/PrinterIcon';
import ProhibitIcon from 'phosphor-svelte/lib/ProhibitIcon';
import PushPinIcon from 'phosphor-svelte/lib/PushPinIcon';
import PushPinSlashIcon from 'phosphor-svelte/lib/PushPinSlashIcon';
import PuzzlePieceIcon from 'phosphor-svelte/lib/PuzzlePieceIcon';
import QrCodeIcon from 'phosphor-svelte/lib/QrCodeIcon';
import QuestionIcon from 'phosphor-svelte/lib/QuestionIcon';
import QuotesIcon from 'phosphor-svelte/lib/QuotesIcon';
import RobotIcon from './RobotIcon.svelte';
import RocketIcon from 'phosphor-svelte/lib/RocketIcon';
import ShieldIcon from 'phosphor-svelte/lib/ShieldIcon';
import SignInIcon from 'phosphor-svelte/lib/SignInIcon';
import SignOutIcon from 'phosphor-svelte/lib/SignOutIcon';
import SlidersHorizontalIcon from 'phosphor-svelte/lib/SlidersHorizontalIcon';
import SparkleIcon from 'phosphor-svelte/lib/SparkleIcon';
import SpinnerGapIcon from 'phosphor-svelte/lib/SpinnerGapIcon';
import SquareIcon from 'phosphor-svelte/lib/SquareIcon';
import StackIcon from 'phosphor-svelte/lib/StackIcon';
import StarIcon from 'phosphor-svelte/lib/StarIcon';
import StopIcon from 'phosphor-svelte/lib/StopIcon';
import StudentIcon from 'phosphor-svelte/lib/StudentIcon';
import TagIcon from 'phosphor-svelte/lib/TagIcon';
import TerminalIcon from './TerminalIcon.svelte';
import TestTubeIcon from 'phosphor-svelte/lib/TestTubeIcon';
import TextAaIcon from 'phosphor-svelte/lib/TextAaIcon';
import TextAUnderlineIcon from 'phosphor-svelte/lib/TextAUnderlineIcon';
import TextAlignLeftIcon from 'phosphor-svelte/lib/TextAlignLeftIcon';
import TextBIcon from 'phosphor-svelte/lib/TextBIcon';
import TextItalicIcon from 'phosphor-svelte/lib/TextItalicIcon';
import TextStrikethroughIcon from 'phosphor-svelte/lib/TextStrikethroughIcon';
import TextUnderlineIcon from 'phosphor-svelte/lib/TextUnderlineIcon';
import ThumbsDownIcon from 'phosphor-svelte/lib/ThumbsDownIcon';
import ThumbsUpIcon from 'phosphor-svelte/lib/ThumbsUpIcon';
import TicketIcon from 'phosphor-svelte/lib/TicketIcon';
import TrashIcon from 'phosphor-svelte/lib/TrashIcon';
import TreeStructureIcon from 'phosphor-svelte/lib/TreeStructureIcon';
import UploadSimpleIcon from 'phosphor-svelte/lib/UploadSimpleIcon';
import UserIcon from 'phosphor-svelte/lib/UserIcon';
import UserPlusIcon from 'phosphor-svelte/lib/UserPlusIcon';
import UsersIcon from 'phosphor-svelte/lib/UsersIcon';
import WarningCircleIcon from 'phosphor-svelte/lib/WarningCircleIcon';
import WarningIcon from 'phosphor-svelte/lib/WarningIcon';
import WaveformIcon from 'phosphor-svelte/lib/WaveformIcon';
import WrenchIcon from 'phosphor-svelte/lib/WrenchIcon';
import XCircleIcon from 'phosphor-svelte/lib/XCircleIcon';
import XIcon from 'phosphor-svelte/lib/XIcon';

export {
  AlienIcon,
  CatIcon,
  CloudIcon,
  CoffeeIcon,
  DesktopIcon,
  DogIcon,
  GameControllerIcon,
  GhostIcon,
  HardDrivesIcon,
  LaptopIcon,
  PlanetIcon,
  PottedPlantIcon,
  RobotIcon,
  RocketIcon,
};

export interface IconDefinition {
  iconName: string;
  prefix?: string;
  icon?: readonly [number, number, readonly string[], string, string | readonly string[]];
}

const icon = (iconName: string): IconDefinition => ({ iconName });

const iconComponents: Record<string, Component<any>> = {
  'align-left': TextAlignLeftIcon,
  apple: AppleLogoIcon,
  'arrow-down': ArrowDownIcon,
  'arrow-left': ArrowLeftIcon,
  'arrow-pointer': CursorClickIcon,
  hand: HandIcon,
  'arrow-right': ArrowRightIcon,
  'arrow-right-arrow-left': ArrowsLeftRightIcon,
  'arrow-rotate-left': ArrowCounterClockwiseIcon,
  'arrow-rotate-right': ArrowClockwiseIcon,
  'arrow-u-down-left': ArrowUDownLeftIcon,
  'arrow-up': ArrowUpIcon,
  'arrow-up-from-bracket': UploadSimpleIcon,
  'arrow-up-right-from-square': ArrowSquareOutIcon,
  'arrows-in-line-vertical': ArrowsInLineVerticalIcon,
  'arrows-out-line-horizontal': ArrowsOutLineHorizontalIcon,
  'arrows-out-line-vertical': ArrowsOutLineVerticalIcon,
  'arrows-rotate': ArrowsClockwiseIcon,
  asterisk: AsteriskIcon,
  at: AtIcon,
  ban: ProhibitIcon,
  bars: ListIcon,
  bell: BellIcon,
  'bell-slash': BellSlashIcon,
  bold: TextBIcon,
  bolt: LightningIcon,
  book: BookIcon,
  'book-open': BookOpenIcon,
  box: PackageIcon,
  'box-archive': ArchiveIcon,
  'box-open': PackageIcon,
  brain: BrainIcon,
  bug: BugIcon,
  'cake-candles': CakeIcon,
  calendar: CalendarIcon,
  camera: CameraIcon,
  'chalkboard-user': ChalkboardTeacherIcon,
  'chart-line': ChartLineUpIcon,
  'chart-simple': ChartBarIcon,
  check: CheckIcon,
  'circle-check': CheckCircleIcon,
  'circle-exclamation': WarningCircleIcon,
  'circle-half-stroke': CircleHalfIcon,
  'circle-info': InfoIcon,
  'circle-notch': SpinnerGapIcon,
  'circle-plus': PlusCircleIcon,
  'circle-question': QuestionIcon,
  'circle-xmark': XCircleIcon,
  'chevron-down': CaretDownIcon,
  'chevron-left': CaretLeftIcon,
  'chevron-right': CaretRightIcon,
  'chevron-up': CaretUpIcon,
  circle: CircleIcon,
  clipboard: ClipboardIcon,
  'clipboard-check': ClipboardTextIcon,
  clock: ClockIcon,
  'clock-rotate-left': ClockCounterClockwiseIcon,
  cloud: CloudIcon,
  'cloud-arrow-up': CloudArrowUpIcon,
  code: CodeIcon,
  'code-branch': GitBranchIcon,
  'code-commit': GitCommitIcon,
  'code-compare': GitDiffIcon,
  'code-fork': GitForkIcon,
  'code-merge': GitMergeIcon,
  'code-pull-request': GitPullRequestIcon,
  columns: ColumnsIcon,
  comment: ChatIcon,
  'comment-dots': ChatDotsIcon,
  'comment-slash': ChatSlashIcon,
  comments: ChatsIcon,
  compress: CornersInIcon,
  'compress-alt': ArrowsInIcon,
  copy: CopyIcon,
  crosshairs: CrosshairIcon,
  cube: CubeIcon,
  database: DatabaseIcon,
  desktop: DesktopIcon,
  display: DesktopIcon,
  download: DownloadSimpleIcon,
  ellipsis: DotsThreeIcon,
  'ellipsis-vertical': DotsThreeVerticalIcon,
  envelope: EnvelopeIcon,
  expand: CornersOutIcon,
  'expand-alt': ArrowsOutIcon,
  eye: EyeIcon,
  'eye-slash': EyeSlashIcon,
  'file-circle-minus': FileMinusIcon,
  'file-circle-plus': FilePlusIcon,
  'file-circle-xmark': FileXIcon,
  'file-code': FileCodeIcon,
  'file-lines': FileTextIcon,
  'file-pen': NotePencilIcon,
  file: FileIcon,
  filter: FunnelIcon,
  flag: FlagIcon,
  flask: FlaskIcon,
  font: TextAaIcon,
  'floppy-disk': FloppyDiskIcon,
  folder: FolderIcon,
  'folder-open': FolderOpenIcon,
  'folder-plus': FolderPlusIcon,
  'folder-tree': FoldersIcon,
  'gauge-high': GaugeIcon,
  gear: GearIcon,
  github: GithubMarkIcon,
  gitlab: GitlabLogoIcon,
  globe: GlobeIcon,
  'grip-lines': DotsSixIcon,
  'grip-vertical': DotsSixIcon,
  hammer: HammerIcon,
  'hard-drive': HardDriveIcon,
  hourglass: HourglassIcon,
  'hourglass-half': HourglassIcon,
  house: HouseIcon,
  'i-cursor': CursorTextIcon,
  image: ImageIcon,
  info: InfoIcon,
  italic: TextItalicIcon,
  key: KeyIcon,
  keyboard: KeyboardIcon,
  laptop: LaptopIcon,
  'layer-group': StackIcon,
  lightbulb: LightbulbIcon,
  link: LinkIcon,
  'link-slash': LinkBreakIcon,
  list: ListIcon,
  'list-check': ListChecksIcon,
  'list-ol': ListNumbersIcon,
  lock: LockIcon,
  'lock-open': LockOpenIcon,
  'magnifying-glass': MagnifyingGlassIcon,
  'magnifying-glass-minus': MagnifyingGlassMinusIcon,
  'magnifying-glass-plus': MagnifyingGlassPlusIcon,
  message: ChatIcon,
  microphone: MicrophoneIcon,
  'mobile-screen-button': DeviceMobileIcon,
  minus: MinusIcon,
  moon: MoonIcon,
  'note-sticky': NoteIcon,
  palette: PaletteIcon,
  'paper-plane': PaperPlaneTiltIcon,
  paperclip: PaperclipIcon,
  paste: ClipboardIcon,
  pause: PauseIcon,
  pen: PenIcon,
  'pen-fancy': PenNibIcon,
  'pen-to-square': NotePencilIcon,
  pencil: PencilSimpleIcon,
  'person-running': PersonSimpleRunIcon,
  play: PlayIcon,
  plug: PlugIcon,
  plus: PlusIcon,
  'plus-minus': PlusMinusIcon,
  print: PrinterIcon,
  'puzzle-piece': PuzzlePieceIcon,
  qrcode: QrCodeIcon,
  'quote-left': QuotesIcon,
  refresh: ArrowsClockwiseIcon,
  reply: ArrowBendUpLeftIcon,
  'right-from-bracket': SignOutIcon,
  'right-to-bracket': SignInIcon,
  'right-left': ArrowsLeftRightIcon,
  robot: RobotIcon,
  rocket: RocketIcon,
  rotate: ArrowClockwiseIcon,
  'rotate-left': ArrowCounterClockwiseIcon,
  'rotate-right': ArrowClockwiseIcon,
  server: HardDrivesIcon,
  shield: ShieldIcon,
  'shield-halved': ShieldIcon,
  sitemap: TreeStructureIcon,
  sliders: SlidersHorizontalIcon,
  'spell-check': CheckIcon,
  sparkle: SparkleIcon,
  spinner: SpinnerGapIcon,
  square: SquareIcon,
  'square-check': CheckSquareIcon,
  'square-pen': NotePencilIcon,
  star: StarIcon,
  stop: StopIcon,
  strikethrough: TextStrikethroughIcon,
  sync: ArrowsClockwiseIcon,
  'table-columns': ColumnsIcon,
  tag: TagIcon,
  terminal: TerminalIcon,
  'thumbs-down': ThumbsDownIcon,
  'thumbs-up': ThumbsUpIcon,
  thumbtack: PushPinIcon,
  'thumbtack-slash': PushPinSlashIcon,
  ticket: TicketIcon,
  trash: TrashIcon,
  'triangle-exclamation': WarningIcon,
  'text-a-underline': TextAUnderlineIcon,
  underline: TextUnderlineIcon,
  'up-right-from-square': ArrowSquareOutIcon,
  user: UserIcon,
  'user-graduate': StudentIcon,
  'user-plus': UserPlusIcon,
  'user-tie': UserIcon,
  users: UsersIcon,
  vial: TestTubeIcon,
  'wand-magic': MagicWandIcon,
  'wand-magic-sparkles': MagicWandIcon,
  'wave-square': WaveformIcon,
  'window-maximize': BrowserIcon,
  'window-restore': CopySimpleIcon,
  wrench: WrenchIcon,
  x: XIcon,
  xmark: XIcon,
};

export function getPhosphorIconComponent(iconDefinition: IconDefinition): Component<any> {
  return iconComponents[iconDefinition.iconName] ?? QuestionIcon;
}

/** UI actions follow Phosphor's regular default; existing brand silhouettes stay unchanged. */
export function getPhosphorIconWeight(iconDefinition: IconDefinition): IconWeight {
  return iconDefinition.iconName === 'apple' || iconDefinition.iconName === 'gitlab'
    ? 'bold'
    : 'regular';
}

export const faAlignLeft = icon('align-left');
export const faApple = icon('apple');
export const faArchive = icon('box-archive');
export const faArrowDown = icon('arrow-down');
export const faArrowLeft = icon('arrow-left');
export const faArrowPointer = icon('arrow-pointer');
export const faArrowRight = icon('arrow-right');
export const faArrowRightArrowLeft = icon('arrow-right-arrow-left');
export const faArrowRotateRight = icon('arrow-rotate-right');
export const faArrowUDownLeft = icon('arrow-u-down-left');
export const faArrowUp = icon('arrow-up');
export const faArrowUpFromBracket = icon('arrow-up-from-bracket');
export const faArrowUpRightFromSquare = icon('arrow-up-right-from-square');
export const faArrowsInLineVertical = icon('arrows-in-line-vertical');
export const faArrowsOutLineHorizontal = icon('arrows-out-line-horizontal');
export const faArrowsOutLineVertical = icon('arrows-out-line-vertical');
export const faArrowsRotate = icon('arrows-rotate');
export const faAsterisk = icon('asterisk');
export const faAt = icon('at');
export const faBan = icon('ban');
export const faBars = icon('bars');
export const faBell = icon('bell');
export const faBellSlash = icon('bell-slash');
export const faBold = icon('bold');
export const faBolt = icon('bolt');
export const faBook = icon('book');
export const faBookOpen = icon('book-open');
export const faBox = icon('box');
export const faBoxArchive = faArchive;
export const faBoxOpen = icon('box-open');
export const faBrain = icon('brain');
export const faBug = icon('bug');
export const faCalendar = icon('calendar');
export const faCamera = icon('camera');
export const faChalkboardTeacher = icon('chalkboard-user');
export const faChartLine = icon('chart-line');
export const faChartSimple = icon('chart-simple');
export const faCheck = icon('check');
export const faCheckCircle = icon('circle-check');
export const faCheckSquare = icon('square-check');
export const faChevronDown = icon('chevron-down');
export const faChevronLeft = icon('chevron-left');
export const faChevronRight = icon('chevron-right');
export const faChevronUp = icon('chevron-up');
export const faCircle = icon('circle');
export const faCircleCheck = faCheckCircle;
export const faCircleExclamation = icon('circle-exclamation');
export const faCircleHalfStroke = icon('circle-half-stroke');
export const faCircleInfo = icon('circle-info');
export const faCircleNotch = icon('circle-notch');
export const faCirclePlus = icon('circle-plus');
export const faCircleQuestion = icon('circle-question');
export const faCircleXmark = icon('circle-xmark');
export const faClipboard = icon('clipboard');
export const faClipboardCheck = icon('clipboard-check');
export const faClock = icon('clock');
export const faCloud = icon('cloud');
export const faCloudArrowUp = icon('cloud-arrow-up');
export const faCode = icon('code');
export const faCodeBranch = icon('code-branch');
export const faCodeCommit = icon('code-commit');
export const faCodeCompare = icon('code-compare');
export const faCodeFork = icon('code-fork');
export const faCodeMerge = icon('code-merge');
export const faCodePullRequest = icon('code-pull-request');
export const faCog = icon('gear');
export const faColumns = icon('columns');
export const faComment = icon('comment');
export const faCommentDots = icon('comment-dots');
export const faCommentSlash = icon('comment-slash');
export const faCompress = icon('compress');
export const faCompressAlt = icon('compress-alt');
export const faCopy = icon('copy');
export const faCrosshairs = icon('crosshairs');
export const faCube = icon('cube');
export const faDatabase = icon('database');
export const faDesktop = icon('desktop');
export const faDisplay = icon('display');
export const faDownload = icon('download');
export const faEdit = icon('pen-to-square');
export const faEllipsis = icon('ellipsis');
export const faEllipsisH = faEllipsis;
export const faEllipsisV = icon('ellipsis-vertical');
export const faEllipsisVertical = faEllipsisV;
export const faGripVertical = icon('grip-vertical');
export const faEnvelope = icon('envelope');
export const faExclamationCircle = faCircleExclamation;
export const faExclamationTriangle = icon('triangle-exclamation');
export const faExpand = icon('expand');
export const faExpandAlt = icon('expand-alt');
export const faExternalLink = icon('arrow-up-right-from-square');
export const faExternalLinkAlt = icon('up-right-from-square');
export const faEye = icon('eye');
export const faHand = icon('hand');
export const faEyeSlash = icon('eye-slash');
export const faFile = icon('file');
export const faFileAlt = icon('file-lines');
export const faFileCircleMinus = icon('file-circle-minus');
export const faFileCirclePlus = icon('file-circle-plus');
export const faFileCircleXmark = icon('file-circle-xmark');
export const faFileCode = icon('file-code');
export const faFileEdit = icon('file-pen');
export const faFileLines = icon('file-lines');
export const faFilter = icon('filter');
export const faFlag = icon('flag');
export const faFlask = icon('flask');
export const faFont = icon('font');
export const faFloppyDisk = icon('floppy-disk');
export const faFolder = icon('folder');
export const faFolderOpen = icon('folder-open');
export const faFolderPlus = icon('folder-plus');
export const faFolderTree = icon('folder-tree');
export const faGear = icon('gear');
export const faGithub = icon('github');
export const faGitlab = icon('gitlab');
export const faGlobe = icon('globe');
export const faGripLines = icon('grip-lines');
export const faHammer = icon('hammer');
export const faHardDrive = icon('hard-drive');
export const faHistory = icon('clock-rotate-left');
export const faHourglass = icon('hourglass');
export const faHourglassHalf = icon('hourglass-half');
export const faHouse = icon('house');
export const faICursor = icon('i-cursor');
export const faImage = icon('image');
export const faInfo = icon('info');
export const faInfoCircle = faCircleInfo;
export const faItalic = icon('italic');
export const faKey = icon('key');
export const faKeyboard = icon('keyboard');
export const faLaptop = icon('laptop');
export const faLayerGroup = icon('layer-group');
export const faLightbulb = icon('lightbulb');
export const faLink = icon('link');
export const faLinkSlash = icon('link-slash');
export const faList = icon('list');
export const faListCheck = icon('list-check');
export const faLock = icon('lock');
export const faMagic = icon('wand-magic');
export const faMagicWandSparkles = icon('wand-magic-sparkles');
export const faMagnifyingGlass = icon('magnifying-glass');
export const faMagnifyingGlassMinus = icon('magnifying-glass-minus');
export const faMagnifyingGlassPlus = icon('magnifying-glass-plus');
export const faMessage = icon('message');
export const faMicrophone = icon('microphone');
export const faMinus = icon('minus');
export const faMobileScreenButton = icon('mobile-screen-button');
export const faMoon = icon('moon');
export const faNoteSticky = icon('note-sticky');
export const faPalette = icon('palette');
export const faPaperPlane = icon('paper-plane');
export const faPaperclip = icon('paperclip');
export const faPaste = icon('paste');
export const faPause = icon('pause');
export const faPen = icon('pen');
export const faPenFancy = icon('pen-fancy');
export const faPenToSquare = icon('pen-to-square');
export const faPencil = icon('pencil');
export const faPersonRunning = icon('person-running');
export const faPlay = icon('play');
export const faPlug = icon('plug');
export const faPlus = icon('plus');
export const faPlusMinus = icon('plus-minus');
export const faPrint = icon('print');
export const faPuzzlePiece = icon('puzzle-piece');
export const faQrcode = icon('qrcode');
export const faQuestionCircle = faCircleQuestion;
export const faQuoteLeft = icon('quote-left');
export const faRefresh = icon('refresh');
export const faReply = icon('reply');
export const faRightFromBracket = icon('right-from-bracket');
export const faRightToBracket = icon('right-to-bracket');
export const faRightLeft = icon('right-left');
export const faRobot = icon('robot');
export const faRocket = icon('rocket');
export const faRotate = icon('rotate');
export const faRotateLeft = icon('rotate-left');
export const faRotateRight = icon('rotate-right');
export const faSearch = faMagnifyingGlass;
export const faSearchMinus = faMagnifyingGlassMinus;
export const faSearchPlus = faMagnifyingGlassPlus;
export const faServer = icon('server');
export const faSettings = icon('gear');
export const faShield = icon('shield');
export const faShieldAlt = icon('shield-halved');
export const faShieldHalved = faShieldAlt;
export const faSitemap = icon('sitemap');
export const faSliders = icon('sliders');
export const faSparkle = icon('sparkle');
export const faSquare = icon('square');
export const faSquareCheck = icon('square-check');
export const faSquarePen = icon('square-pen');
export const faStar = icon('star');
export const faStickyNote = faNoteSticky;
export const faStop = icon('stop');
export const faStrikethrough = icon('strikethrough');
export const faSync = icon('sync');
export const faTableColumns = icon('table-columns');
export const faTag = icon('tag');
export const faTerminal = icon('terminal');
export const faTextAUnderline = icon('text-a-underline');
export const faThumbsDown = icon('thumbs-down');
export const faThumbsUp = icon('thumbs-up');
export const faThumbtack = icon('thumbtack');
export const faThumbtackSlash = icon('thumbtack-slash');
export const faTicket = icon('ticket');
export const faTimes = icon('xmark');
export const faTimesCircle = icon('circle-xmark');
export const faTrash = icon('trash');
export const faTriangleExclamation = faExclamationTriangle;
export const faUnderline = icon('underline');
export const faUpRightFromSquare = icon('up-right-from-square');
export const faUser = icon('user');
export const faUserGraduate = icon('user-graduate');
export const faUserPlus = icon('user-plus');
export const faUserTie = icon('user-tie');
export const faUsers = icon('users');
export const faVial = icon('vial');
export const faWandMagicSparkles = icon('wand-magic-sparkles');
export const faWaveSquare = icon('wave-square');
export const faWindowMaximize = icon('window-maximize');
export const faWindowRestore = icon('window-restore');
export const faWrench = icon('wrench');
export const faXmark = icon('xmark');
export const faXmarkCircle = faCircleXmark;
