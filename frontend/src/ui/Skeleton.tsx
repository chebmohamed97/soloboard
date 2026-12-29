export const Bone = ({ w, h = 12, r }: { w: number | string; h?: number; r?: number | string }) => <i className="skeleton" style={{ width: w, height: h, borderRadius: r }} />;

export function ProjectListSkeleton() {
  return <>{[92, 120, 76].map(w => <div className="skeleton-row" key={w}><Bone w={8} h={8} r="50%"/><Bone w={w}/></div>)}</>;
}

export function CardsSkeleton({ label }: { label: string }) {
  return <div className="section" role="status" aria-label={label}>
    <div className="overview-grid" aria-hidden="true">{[0, 1, 2].map(i => <div className="overview-card" key={i}><Bone w="55%" h={14}/><Bone w="35%"/><Bone w="100%" h={34}/></div>)}</div>
  </div>;
}
