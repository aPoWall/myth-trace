// Sample by travelled distance, so a slow hand and a quick hand can describe the same contour.
export function classifyStroke(points) {
  if (points.length < 3) return 'Unresolved';
  const lengths = [0];
  for (let i=1;i<points.length;i++) lengths.push(lengths[i-1]+Math.hypot(points[i].x-points[i-1].x,points[i].y-points[i-1].y));
  const length = lengths.at(-1);
  if (length < 30) return 'Unresolved';
  const path = [];
  let i=1;
  for (let n=0;n<32;n++) {
    const at = length*n/31;
    while (i<points.length-1 && lengths[i]<at) i++;
    const t=(at-lengths[i-1])/(lengths[i]-lengths[i-1] || 1);
    const a=points[i-1], b=points[i];
    path.push({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
  }
  const first=path[0],last=path.at(-1);
  const dx=last.x-first.x,dy=last.y-first.y, span=Math.hypot(dx,dy)/length;
  if (span>.86) return 'Sweep';
  if (span>.17) return 'Unresolved';
  let area=0;
  for(let n=0;n<path.length;n++) {
    const a=path[n],b=path[(n+1)%path.length];
    area+=a.x*b.y-b.x*a.y;
  }
  return 2*Math.PI*Math.abs(area)/(length*length)>.62 ? 'Orbit' : 'Unresolved';
}
