interface Slice {
  label: string;
  value: number;
  color: string;
}

export function Donut({
  data,
  centerValue,
  centerLabel,
}: {
  data: Slice[];
  centerValue: string | number;
  centerLabel: string;
}) {
  const total = data.reduce((sum, item) => sum + item.value, 0) || 1;
  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <svg width="150" height="150" viewBox="0 0 150 150" role="img" aria-label={centerLabel}>
      <circle cx="75" cy="75" r={radius} fill="none" stroke="rgba(148,163,184,.08)" strokeWidth="13" />
      {data.map((slice) => {
        const length = (slice.value / total) * circumference;
        const element = (
          <circle
            key={slice.label}
            cx="75"
            cy="75"
            r={radius}
            fill="none"
            stroke={slice.color}
            strokeWidth="13"
            strokeDasharray={`${Math.max(length - 2.5, 0)} ${circumference}`}
            strokeDashoffset={-offset}
            transform="rotate(-90 75 75)"
          />
        );
        offset += length;
        return element;
      })}
      <text x="75" y="70" textAnchor="middle" className="donut-center-value">
        {centerValue}
      </text>
      <text x="75" y="87" textAnchor="middle" className="donut-center-label">
        {centerLabel}
      </text>
    </svg>
  );
}

export function DonutLegend({ data }: { data: Slice[] }) {
  return (
    <div className="legend">
      {data.map((slice) => (
        <div className="legend-item" key={slice.label}>
          <i className="swatch" style={{ background: slice.color }} />
          <span>{slice.label}</span>
          <span className="legend-num">{slice.value}</span>
        </div>
      ))}
    </div>
  );
}

export function BarList({ data, unit = '项' }: { data: Slice[]; unit?: string }) {
  const max = Math.max(...data.map((item) => item.value), 1);
  return (
    <div className="bar-list">
      {data.map((item) => (
        <div className="bar-row" key={item.label}>
          <div className="bar-row-head">
            <span className="hstack" style={{ gap: 7 }}>
              <i className="swatch" style={{ width: 7, height: 7, borderRadius: 2, background: item.color, display: 'inline-block' }} />
              {item.label}
            </span>
            <span className="num">
              {item.value} {unit}
            </span>
          </div>
          <div className="bar-track">
            <div
              className="bar-fill"
              style={{ width: `${(item.value / max) * 100}%`, background: item.color, opacity: 0.85 }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
