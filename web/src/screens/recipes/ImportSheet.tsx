import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { errorMessage } from "@/api";
import { Button, Sheet } from "@/ui";
import type { ImportState, RecipeImport } from "../recipe-edit/importDraft";
import { useImportRecipe } from "../recipe-edit/queries";
import { ImportCooking } from "./ImportCooking";
import styles from "./RecipesScreen.module.css";

export interface ImportSheetProps {
  open: boolean;
  onClose: () => void;
}

/** Asks for a recipe link, reads the page, and opens the editor with the draft. */
export function ImportSheet({ open, onClose }: ImportSheetProps) {
  const navigate = useNavigate();
  const importRecipe = useImportRecipe();
  const [url, setUrl] = useState("");
  /** Set when the household already has a recipe from this link. */
  const [duplicate, setDuplicate] = useState<RecipeImport | null>(null);

  function close() {
    importRecipe.reset();
    setDuplicate(null);
    setUrl("");
    onClose();
  }

  function review(result: RecipeImport) {
    const state: ImportState = { recipeImport: result.draft };
    close();
    void navigate({ to: "/recipes/new", state: state as never });
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const value = url.trim();
    if (value === "" || importRecipe.isPending) return;
    importRecipe.mutate(value, {
      onSuccess: (result) => (result.existing.length > 0 ? setDuplicate(result) : review(result)),
    });
  }

  return (
    <Sheet
      open={open}
      onClose={close}
      title="Import from link"
      footer={
        duplicate === null ? (
          <>
            <Button onClick={close}>Cancel</Button>
            {!importRecipe.isPending && (
              <Button variant="primary" onClick={() => submit()}>
                Import
              </Button>
            )}
          </>
        ) : (
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" onClick={() => review(duplicate)}>
              Import anyway
            </Button>
          </>
        )
      }
    >
      {importRecipe.isPending ? (
        <ImportCooking />
      ) : duplicate === null ? (
        <form className={styles.importForm} onSubmit={submit} noValidate>
          <label className={styles.importField}>
            <span className={styles.importLabel}>Recipe link</span>
            <input
              className={styles.importInput}
              type="url"
              inputMode="url"
              autoComplete="off"
              autoFocus
              placeholder="https://"
              value={url}
              onChange={(event) => {
                setUrl(event.target.value);
                if (importRecipe.isError) importRecipe.reset();
              }}
            />
          </label>
          <p className={styles.importHint}>We read the recipe from the page. You check it before it is saved.</p>
          {importRecipe.isError && (
            <p className={styles.importError} role="alert">
              {errorMessage(importRecipe.error)}
            </p>
          )}
        </form>
      ) : (
        <div className={styles.importForm}>
          <p className={styles.importWarning} role="alert">
            You already have this recipe
          </p>
          <ul className={styles.importList}>
            {duplicate.existing.map((recipe) => (
              <li key={recipe.id}>
                <Link to="/recipes/$slug" params={{ slug: recipe.slug }} onClick={close}>
                  {recipe.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Sheet>
  );
}
