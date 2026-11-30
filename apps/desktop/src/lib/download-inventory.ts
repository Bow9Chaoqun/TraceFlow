// Completed history counts tasks; the library counts distinct assets, including imports.
export function completedInventory(jobs: readonly {assetId?: number; libraryStatus?: string}[]) {
  const assets = new Set<number>();
  let removed = 0, missing = 0;
  for (const job of jobs) {
    if (job.libraryStatus === "ready" && job.assetId != null) assets.add(job.assetId);
    if (job.libraryStatus === "removed") removed++;
    if (job.libraryStatus === "missing") missing++;
  }
  return {tasks:jobs.length, assets:assets.size, removed, missing};
}

export function hasLinkedLibraryAsset(job: {assetId?: number; libraryStatus?: string}) {
  return job.assetId != null && job.libraryStatus !== "removed" && job.libraryStatus !== "untracked";
}
export function hasDownloadFile(job: {path?: string; libraryStatus?: string}) {
  return Boolean(job.path) && job.libraryStatus !== "missing";
}
