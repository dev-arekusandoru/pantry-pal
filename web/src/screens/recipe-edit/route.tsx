import { createRoute, useLocation } from "@tanstack/react-router";
import { shellRoute } from "@/app/routes";
import { draftFromRouterState } from "./importDraft";
import { RecipeEditorScreen } from "./RecipeEditor";

export const newRecipeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/recipes/new",
  staticData: { tab: "recipes", hideNavOnMobile: true },
  component: NewRecipePage,
});

/** An import draft arrives in router state, so a refresh keeps it. */
function NewRecipePage() {
  const state = useLocation({ select: (location) => location.state });
  return <RecipeEditorScreen importDraft={draftFromRouterState(state)} />;
}

export const editRecipeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/recipes/$slug/edit",
  staticData: { tab: "recipes", hideNavOnMobile: true },
  component: EditRecipePage,
});

function EditRecipePage() {
  const { slug } = editRecipeRoute.useParams();
  return <RecipeEditorScreen key={slug} slug={slug} />;
}
