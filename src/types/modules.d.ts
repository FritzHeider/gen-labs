declare module "lucide-react" {
  import React from "react";

  export type LucideIcon = React.FC<
    React.SVGProps<SVGSVGElement> & {
      size?: number | string;
      color?: string;
      strokeWidth?: number | string;
      className?: string;
    }
  >;

  export const Sparkles: LucideIcon;
  export const Layers: LucideIcon;
  export const Film: LucideIcon;
  export const Camera: LucideIcon;
  export const Play: LucideIcon;
  export const CheckCircle2: LucideIcon;
  export const AlertCircle: LucideIcon;
  export const Loader2: LucideIcon;
  export const Download: LucideIcon;
  export const Eye: LucideIcon;
  export const Maximize2: LucideIcon;
  export const Undo2: LucideIcon;
  export const Redo2: LucideIcon;
  export const ArrowLeftRight: LucideIcon;
  export const ZoomIn: LucideIcon;
  export const ZoomOut: LucideIcon;
  export const Move: LucideIcon;
  export const Sliders: LucideIcon;
  export const RefreshCw: LucideIcon;
  export const Trash2: LucideIcon;
  export const Share2: LucideIcon;
  export const Settings: LucideIcon;
  export const Eraser: LucideIcon;
  export const Brush: LucideIcon;
  export const Lock: LucideIcon;
  export const Plus: LucideIcon;
  export const Wand2: LucideIcon;
  export const GripVertical: LucideIcon;
  export const History: LucideIcon;
  export const RotateCcw: LucideIcon;
  export const X: LucideIcon;
  export const GitBranch: LucideIcon;
  export const Pin: LucideIcon;
  export const FolderOpen: LucideIcon;
  export const CornerLeftUp: LucideIcon;
  export const ArrowRight: LucideIcon;
  export const Volume2: LucideIcon;
  export const VolumeX: LucideIcon;
  export const FileText: LucideIcon;
  export const Clapperboard: LucideIcon;
  export const Upload: LucideIcon;
  export const Image: LucideIcon;
  export const Clock: LucideIcon;
  export const MapPin: LucideIcon;
  export const MessageSquare: LucideIcon;
  export const Send: LucideIcon;
  export const Check: LucideIcon;
  export const Copy: LucideIcon;
  export const ExternalLink: LucideIcon;
  export const Link2: LucideIcon;
  export const Shield: LucideIcon;
  export const ShieldCheck: LucideIcon;
  export const BarChart3: LucideIcon;
  export const Coins: LucideIcon;
  export const Activity: LucideIcon;
  export const Gauge: LucideIcon;
  export const Cpu: LucideIcon;
  export const Palette: LucideIcon;
  export const Pencil: LucideIcon;
  export const Info: LucideIcon;
  export const ChevronLeft: LucideIcon;
  export const ChevronRight: LucideIcon;
  export const Compass: LucideIcon;
  export const Tag: LucideIcon;
  export const Aperture: LucideIcon;
  export const Sparkle: LucideIcon;
  export const Orbit: LucideIcon;
  export const Box: LucideIcon;
  export const RotateCw: LucideIcon;
  export const Contrast: LucideIcon;
  export const Pause: LucideIcon;

  const icons: Record<string, LucideIcon>;
  export default icons;
}
