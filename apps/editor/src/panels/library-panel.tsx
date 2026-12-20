import { ScrollArea } from "@/components/ui/scroll-area";
import { useEditor } from "@/shell/context";
import { ComponentGlyph } from "@/shell/glyphs";

/** The project's components, grouped as the library groups them. */
export function LibraryPanel() {
  const { data } = useEditor();
  const groups = new Map<string, typeof data.components>();
  for (const component of data.components) {
    const list = groups.get(component.group) ?? [];
    list.push(component);
    groups.set(component.group, list);
  }

  return (
    <ScrollArea className="h-full" contentClassName="px-2 pt-1 pb-2">
      {[...groups].map(([group, components]) => (
        <section key={group} aria-label={group} className="pb-2">
          <h3 className="px-2 pt-2 pb-1 text-2xs text-muted-foreground">
            {group}
          </h3>
          <ul className="flex flex-col gap-px">
            {components.map((component) => (
              <li
                key={component.id}
                className="flex h-7.5 items-center gap-2 rounded-md px-2 text-sm"
              >
                <ComponentGlyph className="text-iris" />
                <span className="min-w-0 flex-1 truncate">
                  {component.name}
                </span>
                <span className="text-2xs text-muted-foreground tabular-nums">
                  {component.variants.length} variants
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </ScrollArea>
  );
}
