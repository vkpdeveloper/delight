// One artboard of one version, drawn read-only at a chosen width and in
// chosen modes, and scaled down to fit the space it is given. Both sides of
// a comparison use it with the same width and modes, so they line up.

import type { Artboard, Library, Node } from "@delight/protocol";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArtboardRenderer,
  type AssetUrlResolver,
  createPreviewState,
  type ModeChoice,
} from "@/features/preview";
import { cn } from "@/lib/utils";

export interface DrawArtboardProps {
  artboard: Artboard;
  nodes: readonly Node[];
  library: Library;
  width: number;
  modes: ModeChoice;
  assetUrl?: AssetUrlResolver;
}

export type DrawArtboard = (props: DrawArtboardProps) => ReactNode;

function DefaultDraw(props: DrawArtboardProps) {
  const [state] = useState(() => createPreviewState());
  const source = useMemo(
    () => ({
      artboard: props.artboard,
      nodes: props.nodes,
      library: props.library,
    }),
    [props.artboard, props.nodes, props.library],
  );
  return (
    <ArtboardRenderer
      source={source}
      mode="edit"
      width={props.width}
      modes={props.modes}
      selection={[]}
      state={state}
      assetUrl={props.assetUrl}
    />
  );
}

const defaultDraw: DrawArtboard = (props) => <DefaultDraw {...props} />;

/** How an artboard is drawn. Tests swap in a light stand-in. */
export const DrawArtboardContext = createContext<DrawArtboard>(defaultDraw);

export interface ArtboardViewProps extends DrawArtboardProps {
  /** Names this side, such as "Billing approved" or "Current". */
  label: string;
  className?: string;
}

/** Scales `width` CSS pixels down to the container's width, never up. */
function useFitScale(width: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setAvailable(element.clientWidth || null);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = available ? Math.min(1, available / width) : 1;
  return { ref, scale };
}

export function ArtboardView({
  label,
  className,
  ...props
}: ArtboardViewProps) {
  const draw = useContext(DrawArtboardContext);
  const { ref, scale } = useFitScale(props.width);
  return (
    <figure
      aria-label={label}
      className={cn("flex min-w-0 flex-col gap-2", className)}
      data-artboard-id={props.artboard.id}
    >
      <div ref={ref} className="w-full min-w-0">
        <div
          className="overflow-hidden rounded-md bg-card shadow-sm ring-1 ring-border"
          style={{
            width: props.width * scale,
            height: props.artboard.height * scale,
          }}
        >
          <div
            style={{
              width: props.width,
              transform: scale === 1 ? undefined : `scale(${scale})`,
              transformOrigin: "top left",
            }}
          >
            {draw(props)}
          </div>
        </div>
      </div>
    </figure>
  );
}

/** Stands where a version has no such artboard. */
export function MissingArtboard({ message }: { message: string }) {
  return (
    <div className="flex min-h-40 items-center justify-center rounded-md border border-dashed p-6 text-center text-muted-foreground text-sm">
      {message}
    </div>
  );
}
