import { VisuallyHidden } from "radix-ui";
import { useEffect, useState } from "react";
import { Emoji } from "@/ui";
import styles from "./ImportCooking.module.css";

const LINES = [
  "Reading the page…",
  "Chopping the ingredients…",
  "Sorting the steps…",
  "Finding your pantry matches…",
  "Tasting for salt…",
];

/** Ingredients that drop into the pot in turn. Each has its own delay in the CSS. */
const DROPS = ["tomato", "garlic", "onion", "carrot", "basil"];

const LINE_MS = 1800;

/** Shown while the server reads a recipe page: ingredients fall into a pot, and the line below changes. */
export function ImportCooking() {
  const [line, setLine] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setLine((current) => (current + 1) % LINES.length), LINE_MS);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className={styles.cooking} role="status">
      <div className={styles.scene} aria-hidden="true">
        {DROPS.map((code) => (
          <Emoji key={code} code={code} size={30} className={styles.drop} />
        ))}
        <span className={styles.steam} />
        <Emoji code="clay-pot" size={84} className={styles.pot} />
      </div>
      {/* The changing line is for show; a screen reader hears one stable message. */}
      <p className={styles.line} aria-hidden="true">
        {LINES[line]}
      </p>
      <VisuallyHidden.Root>Importing the recipe. This can take a few seconds.</VisuallyHidden.Root>
    </div>
  );
}
