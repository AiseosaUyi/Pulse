// Shown while an Ads page loads its numbers: the same shapes as the page,
// so nothing jumps when the data arrives.

const block = "rounded-2xl border border-border/50 bg-card";
const bar = "rounded bg-sidebar animate-skeleton";

export default function AdsLoading() {
  return (
    <div className="p-4 md:p-8 max-w-[1440px] space-y-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading your ads</span>
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-2">
          <div className={`${bar} h-7 w-20`} />
          <div className={`${bar} h-4 w-48`} />
        </div>
        <div className={`${bar} h-9 w-56 rounded-full`} />
      </div>
      <div className={`${bar} h-8 w-64`} />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className={`${block} h-24 p-4`}>
                <div className={`${bar} h-3 w-16`} />
                <div className={`${bar} mt-3 h-6 w-24`} />
              </div>
            ))}
          </div>
          <div className={`${block} h-56 p-5`}>
            <div className={`${bar} h-4 w-32`} />
            <div className={`${bar} mt-6 h-36 w-full`} />
          </div>
          <div className={`${block} p-5 space-y-3`}>
            <div className={`${bar} h-4 w-24`} />
            {[0, 1, 2].map((i) => (
              <div key={i} className={`${bar} h-10 w-full`} />
            ))}
          </div>
        </div>
        <div className={`${block} h-64 p-4 space-y-3`}>
          <div className={`${bar} h-4 w-28`} />
          <div className={`${bar} h-16 w-full`} />
          <div className={`${bar} h-16 w-full`} />
        </div>
      </div>
    </div>
  );
}
