// The screens are written by `bun run export` from the Billing and
// Prototype fixtures. The prototype's screen changes are callback props.
import { Billing } from "./delight/Billing";
import { BillingPrototype } from "./delight/BillingPrototype";

export function App() {
  return (
    <>
      <Billing />
      <BillingPrototype
        onLogoHover={(active) => console.info("Settings menu", active)}
        onUpgradeThePlan={() => console.info("Upgrade the plan")}
        onSaveButtonClick={() => window.history.back()}
      />
    </>
  );
}
