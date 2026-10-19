import {
  createLibraryTabs,
  createSearchTab,
  updateSearchTabFilters,
  updateSearchTabFolder,
  updateSearchTabQuery,
} from "../src/js/main/searchTabs";

const folderNames: Record<string, string> = {
  foley: "Foley",
  risers: "Risers",
};
const folderNameForId = (folderId: string) => folderNames[folderId] || "";
const assert = (condition: unknown, message: string) => {
  if (!condition) throw new Error(message);
};

let tabs = createLibraryTabs();
assert(tabs[0].label === "All sounds" && tabs[0].folderId === "all", "The library tab should start at All sounds.");

tabs = updateSearchTabFolder(tabs, tabs[0].id, "foley", folderNameForId);
assert(tabs[0].label === "Foley" && tabs[0].folderId === "foley", "Selecting a folder should name and scope the active tab.");

tabs = updateSearchTabQuery(tabs, tabs[0].id, "music", folderNameForId);
const secondTab = createSearchTab("search-2");
tabs = [...tabs, secondTab];
assert(secondTab.label === "All sounds" && secondTab.folderId === "all" && secondTab.query === "", "A new tab starts at All sounds with an empty query.");
assert(tabs[0].query === "music" && tabs[0].folderId === "foley", "Opening a new tab preserves the old tab's search and scope.");
tabs = updateSearchTabQuery(tabs, tabs[0].id, "", folderNameForId);

const firstTabBeforeSecondUpdate = tabs[0];
tabs = updateSearchTabFolder(tabs, secondTab.id, "risers", folderNameForId);
assert(tabs[0].folderId === "foley" && tabs[0].label === "Foley", "Changing one tab must not change another tab's folder.");
assert(tabs[0] === firstTabBeforeSecondUpdate, "Unchanged tabs should retain object identity and avoid unnecessary rerenders.");
assert(tabs[1].folderId === "risers" && tabs[1].label === "Risers", "The active tab should remember its own folder.");

tabs = updateSearchTabQuery(tabs, secondTab.id, "  impact  ", folderNameForId);
assert(tabs[1].label === "impact", "A search query should take priority in the tab title.");

tabs = updateSearchTabQuery(tabs, secondTab.id, "", folderNameForId);
assert(tabs[1].label === "Risers", "Clearing a query should restore the selected folder name.");

const emptyTab = createSearchTab("search-3");
assert(emptyTab.label === "All sounds", "An unscoped empty tab starts at All sounds.");

const missingFolderTab = updateSearchTabFolder([createSearchTab("search-4")], "search-4", "missing", folderNameForId)[0];
assert(missingFolderTab.label === "New search", "A missing folder should fall back to a safe tab label.");

tabs = updateSearchTabFolder(tabs, tabs[0].id, "all", folderNameForId);
assert(tabs[0].label === "All sounds", "Returning the library tab to the root should restore All sounds.");
assert(tabs[1].folderId === "risers", "Resetting one tab must preserve every other tab's folder scope.");

const untouchedTab = tabs[1];
tabs = updateSearchTabFilters(tabs, tabs[0].id, { filter: "favorites", favoriteCollection: "impacts", labelFilter: "purple" });
assert(tabs[0].filter === "favorites" && tabs[0].favoriteCollection === "impacts" && tabs[0].labelFilter === "purple", "Favorites, collection and color belong to the active tab.");
assert(tabs[1] === untouchedTab && tabs[1].filter === "all", "Editing one tab's filters must not change another tab or its identity.");
const freshTab = createSearchTab("search-fresh");
tabs = [...tabs, freshTab];
assert(freshTab.filter === "all" && freshTab.favoriteCollection === "all" && freshTab.labelFilter === undefined, "New tabs cannot inherit Favorites, collections or color filters.");
tabs = updateSearchTabQuery(tabs, tabs[0].id, "impact", folderNameForId);
tabs = updateSearchTabFolder(tabs, tabs[0].id, "foley", folderNameForId);
assert(tabs[0].filter === "favorites" && tabs[0].favoriteCollection === "impacts" && tabs[0].labelFilter === "purple", "Query and folder updates preserve the tab's own filters.");
tabs = updateSearchTabFilters(tabs, freshTab.id, { filter: "ambience" });
assert(tabs[0].filter === "favorites" && tabs[2].filter === "ambience", "Returning to either tab restores its own filter.");
tabs = updateSearchTabFilters(tabs, tabs[0].id, { filter: "all", labelFilter: undefined });
assert(tabs[0].filter === "all" && tabs[0].labelFilter === undefined && tabs[2].filter === "ambience", "Clearing filters affects only the active tab and removes its color filter.");

console.log("Search tab smoke test passed.");
