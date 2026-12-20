/**
 * The shell's stand-in for the Prototype tab: the live project fills the
 * slot with interactions and flows, and the stand-in says what goes here.
 */
export function PrototypePanel() {
  return (
    <section
      aria-label="Prototype"
      className="flex w-full min-w-0 max-w-full flex-col items-center gap-1 px-4 py-6 text-center text-muted-foreground text-xs"
    >
      <p>Interactions and flows show here.</p>
      <p>
        Select a layer to say what happens when people use it in Preview, or
        an artboard to start a flow there.
      </p>
    </section>
  );
}
