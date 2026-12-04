// Local, bounded offline vocal editing. No network, models or realtime graph.
export const VOCAL_CONFIG=Object.freeze({analysisRate:16000,outputRate:32000,maxInputSeconds:60,
  hop:160,frame:768,minHz:70,maxHz:420,voicedConfidence:.77,minSlice:.16,maxSlice:2.8,
  mergeGap:.12,fadeSeconds:.012,scale:[0,1,3,5,7,8,10],tailSeconds:1.1,melody:[53,56,51,48],lowRatio:.5,lowBlend:.58,wsolaSearch:192});
const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
export function resample(input,from,to){
  if(from===to)return input.slice();const result=new Float32Array(Math.max(1,Math.round(input.length*to/from))),ratio=from/to;
  for(let i=0;i<result.length;i++){const p=i*ratio,j=Math.floor(p),f=p-j;result[i]=(input[j]||0)*(1-f)+(input[j+1]||0)*f;}return result;
}
export function findSlices(input,rate){
  const hop=Math.round(rate*.02),energy=[];let peak=0;
  for(let i=0;i<input.length;i+=hop){let sum=0,n=Math.min(hop,input.length-i);for(let j=0;j<n;j++)sum+=input[i+j]**2;const rms=Math.sqrt(sum/Math.max(1,n));energy.push(rms);peak=Math.max(peak,rms);}
  if(peak<.004)return [];
  const threshold=Math.max(.003,peak*.09),gap=Math.ceil(VOCAL_CONFIG.mergeGap/.02),regions=[];let start=-1,last=0;
  for(let i=0;i<=energy.length+gap;i++){
    if((energy[i]||0)>threshold){if(start<0)start=Math.max(0,i-1);last=i;}
    else if(start>=0&&i-last>gap){const begin=start*hop/rate,end=Math.min(input.length/rate,(last+2)*hop/rate);if(end-begin>=VOCAL_CONFIG.minSlice)regions.push({start:begin,end});start=-1;}
  }
  const slices=[];
  for(const r of regions){let begin=r.start;while(r.end-begin>VOCAL_CONFIG.maxSlice){const ideal=Math.round((begin+VOCAL_CONFIG.maxSlice*.8)/.02),radius=12;let split=ideal;for(let j=ideal-radius;j<=ideal+radius;j++)if((energy[j]??1)<(energy[split]??1))split=j;const end=Math.max(begin+.4,split*.02);slices.push({start:begin,end});begin=end;}if(r.end-begin>=VOCAL_CONFIG.minSlice)slices.push({start:begin,end:r.end});}
  return slices.map((s,i)=>({...s,label:`фраза ${String(i+1).padStart(2,'0')}`}));
}
export function detectPitch(input,rate=VOCAL_CONFIG.analysisRate){
  const {frame,hop,minHz,maxHz}=VOCAL_CONFIG,minLag=Math.floor(rate/maxHz),maxLag=Math.ceil(rate/minHz),result=[];
  const diff=new Float64Array(maxLag+2);
  for(let at=0;at<input.length;at+=hop){
    const begin=Math.max(0,Math.min(input.length-frame,at-frame/2));let rms=0,mean=0;
    for(let i=0;i<frame;i++)mean+=(input[begin+i]||0)/frame;
    for(let i=0;i<frame;i++)rms+=((input[begin+i]||0)-mean)**2;rms=Math.sqrt(rms/frame);
    let hz=0,confidence=0;
    if(rms>.006){
      let sum=0;diff[0]=1;
      for(let lag=1;lag<=maxLag+1;lag++){let d=0;for(let j=0;j<frame-maxLag-1;j++){const a=input[begin+j]||0,b=input[begin+j+lag]||0;d+=(a-b)**2;}sum+=d;diff[lag]=sum?d*lag/sum:1;}
      let best=0;
      for(let lag=minLag;lag<maxLag;lag++)if(diff[lag]<.20){while(lag+1<=maxLag&&diff[lag+1]<diff[lag])lag++;best=lag;break;}
      if(best){const a=diff[best-1],b=diff[best],c=diff[best+1],den=a-2*b+c,sub=den?clamp(.5*(a-c)/den,-1,1):0;hz=rate/(best+sub);confidence=1-b;}
    }
    result.push({at,hz,confidence,rms});
  }
  return result;
}
export function scaleFrequency(hz){
  const midi=69+12*Math.log2(hz/440);let chosen=0,distance=Infinity;
  for(let n=Math.floor(midi)-3;n<=Math.ceil(midi)+3;n++){if(!VOCAL_CONFIG.scale.includes(((n%12)+12)%12))continue;const d=Math.abs(n-midi);if(d<distance){distance=d;chosen=n;}}
  return 440*2**((chosen-69)/12);
}
// Pitch-synchronous overlap-add. Only stable voiced islands are replaced.
// Analysis and synthesis retain the same time axis; consonants are copied intact.
export function tuneVoice(input,rate=VOCAL_CONFIG.analysisRate,{targetHz=null}={}){
  const track=detectPitch(input,rate),hop=VOCAL_CONFIG.hop,out=input.slice(),render=new Float32Array(input.length),weights=new Float32Array(input.length);
  const voiced=f=>f?.hz>0&&f.confidence>=VOCAL_CONFIG.voicedConfidence;
  const islands=[];let start=-1;
  for(let i=0;i<=track.length;i++){if(voiced(track[i])){if(start<0)start=i;}else if(start>=0){if(i-start>=5)islands.push([start,i]);start=-1;}}
  let corrected=0;
  for(const [first,last] of islands){
    const left=first*hop,right=Math.min(input.length,last*hop),marks=[];let p=left;
    while(p<right){const f=track[Math.min(last-1,Math.floor(p/hop))],period=rate/f.hz;let best=Math.round(p),peak=-Infinity;const radius=period*.22;
      for(let j=Math.max(left,Math.round(p-radius));j<=Math.min(right-1,Math.round(p+radius));j++)if(input[j]>peak){peak=input[j];best=j;}
      if(!marks.length||best>marks.at(-1)+period*.45)marks.push(best);p=Math.max(p+period,best+period*.78);
    }
    if(marks.length<3)continue;let markIndex=0;
    for(let center=left;center<right;){
      const frame=track[Math.min(last-1,Math.floor(center/hop))],near=[track[Math.max(first,Math.floor(center/hop)-1)].hz,frame.hz,track[Math.min(last-1,Math.floor(center/hop)+1)].hz].sort((a,b)=>a-b)[1];
      const target=targetHz||scaleFrequency(near),period=rate/near;
      while(markIndex+1<marks.length&&Math.abs(marks[markIndex+1]-center)<Math.abs(marks[markIndex]-center))markIndex++;
      const source=marks[markIndex],radius=Math.ceil(period);
      for(let offset=-radius;offset<=radius;offset++){const at=Math.round(center+offset),from=source+offset;if(at<left||at>=right||from<0||from>=input.length)continue;const weight=.5+.5*Math.cos(Math.PI*offset/radius);render[at]+=input[from]*weight;weights[at]+=weight;}
      center+=rate/target;
    }
    const fade=rate*.012;
    for(let i=left;i<right;i++)if(weights[i]>.001){const blend=clamp(Math.min(i-left,right-i)/fade);out[i]=input[i]*(1-blend)+render[i]/weights[i]*blend;corrected++;}
  }
  return {samples:out,stats:{voicedFrames:track.filter(voiced).length,totalFrames:track.length,correctedSamples:corrected,scale:'F minor',method:'YIN + TD-PSOLA'}};
}
// WSOLA for modest phrase compression. Pitch is independent of placement time.
export function fitPhrase(input,length){
  if(input.length<=length)return input.slice();
  const frame=640,hop=160,search=VOCAL_CONFIG.wsolaSearch,rate=input.length/length,out=new Float32Array(length+frame),weights=new Float32Array(out.length);let previous=0;
  for(let at=0;at<length;at+=hop){let chosen=Math.min(input.length-frame,Math.round(at*rate));
    if(at&&chosen>search){let best=-Infinity;for(let candidate=chosen-search;candidate<=Math.min(input.length-frame,chosen+search);candidate+=4){let cross=0,a2=0,b2=0;for(let j=0;j<frame-hop;j+=4){const a=input[previous+hop+j]||0,b=input[candidate+j]||0;cross+=a*b;a2+=a*a;b2+=b*b;}const score=cross/Math.sqrt(a2*b2+1e-12);if(score>best){best=score;chosen=candidate;}}}
    for(let j=0;j<frame;j++){const weight=.5-.5*Math.cos(2*Math.PI*j/(frame-1));out[at+j]+=(input[chosen+j]||0)*weight;weights[at+j]+=weight;}previous=chosen;
  }
  for(let i=0;i<length;i++)out[i]/=Math.max(.001,weights[i]);return out.slice(0,length);
}
function vocalColor(input,rate,style){
  const out=new Float32Array(input.length),hp=Math.exp(-2*Math.PI*90/rate);let x0=0,y0=0,envelope=0;
  const drive=style==='low'?7:style==='melody'?2.4:style==='hard'?3.6:style==='chop'?2.1:1.15;
  for(let i=0;i<input.length;i++){const x=input[i],y=hp*(y0+x-x0);x0=x;y0=y;envelope=Math.max(Math.abs(y),envelope*.997);const compression=envelope>.18?(.18+(envelope-.18)*.3)/envelope:1;out[i]=Math.tanh(y*compression*drive)/Math.tanh(drive);}
  return out;
}
export function octaveDown(input,rate=VOCAL_CONFIG.analysisRate){
  return fitPhrase(resample(input,rate*VOCAL_CONFIG.lowRatio,rate),input.length);
}
export function encodeWav(channels,rate){
  const frames=channels[0].length,count=channels.length,buffer=new ArrayBuffer(44+frames*count*3),v=new DataView(buffer);
  const word=(at,s)=>{for(let i=0;i<s.length;i++)v.setUint8(at+i,s.charCodeAt(i));};word(0,'RIFF');v.setUint32(4,buffer.byteLength-8,true);word(8,'WAVE');word(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,count,true);v.setUint32(24,rate,true);v.setUint32(28,rate*count*3,true);v.setUint16(32,count*3,true);v.setUint16(34,24,true);word(36,'data');v.setUint32(40,frames*count*3,true);
  let at=44;for(let i=0;i<frames;i++)for(const c of channels){let n=Math.round(clamp(c[i],-1,1)*(c[i]<0?8388608:8388607));v.setUint8(at++,n&255);v.setUint8(at++,(n>>8)&255);v.setUint8(at++,(n>>16)&255);}return buffer;
}
export function createRemix({voice,voiceRate,beat,beatRate,bpm=140,bars=16,style='hard',cuts=null,beatLevel=.8,voiceLevel=1},progress=()=>{}){
  if(!(voice?.length>0)||!Number.isFinite(voiceRate)||voiceRate<8000)throw Error('Пустая или некорректная запись голоса.');
  const cfg=VOCAL_CONFIG,sr=cfg.analysisRate,source=resample(voice.subarray(0,Math.floor(voiceRate*cfg.maxInputSeconds)),voiceRate,sr),duration=source.length/sr;
  const slices=(cuts||findSlices(source,sr)).filter(s=>s.end>s.start&&s.start>=0&&s.end<=duration+.02);
  if(!slices.length)throw Error('Речь не найдена. Запиши фразу ближе к микрофону или открой другой файл.');
  bpm=clamp(bpm,70,180);bars=Math.round(clamp(bars,4,32));const bar=240/bpm,outRate=cfg.outputRate,n=Math.ceil((bars*bar+cfg.tailSeconds)*outRate),wet=new Float32Array(n),placements=[],processed=new Map();let tuned=0;
  const place=(clip,at,level=1,reverse=false)=>{const fade=Math.round(outRate*cfg.fadeSeconds),offset=Math.round(at*outRate);for(let i=0;i<clip.length&&offset+i<n;i++){const edge=Math.min(1,i/fade,(clip.length-1-i)/fade);wet[offset+i]+=(clip[reverse?clip.length-1-i:i]||0)*edge*level;}};
  const count=bars-2;
  for(let i=0;i<count;i++){
    const index=i%slices.length,slice=slices[index],cacheKey=style==='melody'?`${index}:${i%cfg.melody.length}`:index;let clip=processed.get(cacheKey);
    if(!clip){let raw=source.slice(Math.floor(slice.start*sr),Math.floor(slice.end*sr));let peak=0;for(const x of raw)peak=Math.max(peak,Math.abs(x));if(peak>.001)for(let j=0;j<raw.length;j++)raw[j]*=.45/peak;
      if(['tune','low','melody'].includes(style)){
        const options=style==='melody'?{targetHz:440*2**((cfg.melody[i%cfg.melody.length]-69)/12)}:{};
        const tunedVoice=tuneVoice(raw,sr,options);tuned+=tunedVoice.stats.correctedSamples;
        if(style==='low'){const lower=octaveDown(tunedVoice.samples,sr);for(let j=0;j<raw.length;j++)raw[j]=raw[j]*(1-cfg.lowBlend)+lower[j]*cfg.lowBlend;}
        else raw=tunedVoice.samples;
      }
      raw=fitPhrase(raw,Math.floor(bar*.88*sr));clip=resample(vocalColor(raw,sr,style),sr,outRate);processed.set(cacheKey,clip);
    }
    const at=(i+1)*bar+.035;place(clip,at,.90*voiceLevel);placements.push({bar:i+2,at,sourceStart:slice.start,sourceEnd:slice.end,label:slice.label||`фраза ${index+1}`,duration:clip.length/outRate});
    if(!['tune','melody'].includes(style)&&(i%2===1||style==='chop')){const tail=clip.slice(-Math.min(clip.length,Math.floor(bar*.18*outRate)));place(tail,at+bar*.75,.40*voiceLevel);if(style==='chop')place(tail,at+bar*.875,.28*voiceLevel,i%4===3);}
    progress((i+1)/count*.8);
  }
  // Bounded tempo-synced room, independent from the dry source.
  const echo=Math.round(60/bpm*.75*outRate),original=wet.slice();for(let i=echo;i<n;i++)wet[i]+=original[i-echo]*(style==='tune'?.20:.11);
  const music=(beat?.length?beat:[new Float32Array(1)]).map(c=>resample(c,beatRate||outRate,outRate));
  let beatEnergy=0,beatSamples=0;for(const c of music)for(const x of c){beatEnergy+=x*x;beatSamples++;}const beatRMS=Math.sqrt(beatEnergy/Math.max(1,beatSamples));
  const mix=[new Float32Array(n),new Float32Array(n)];let envelope=0,peak=0;
  for(let i=0;i<n;i++){envelope=Math.max(Math.abs(wet[i]),envelope*.999);const duck=1-clamp(envelope*.6,0,.30);for(let c=0;c<2;c++){const backing=music[c%music.length],x=(backing[i]||0)*beatLevel*duck+wet[i]*.65;mix[c][i]=x;peak=Math.max(peak,Math.abs(x));}}
  let totalEnergy=0;for(const c of mix)for(const x of c)totalEnergy+=x*x;const rms=Math.sqrt(totalEnergy/(2*n));
  const gain=Math.min(peak>0?.91/peak:1,rms>.001?.12/rms:1,3);for(const c of mix)for(let i=0;i<n;i++)c[i]*=gain;
  let wetPeak=0;for(const x of wet)wetPeak=Math.max(wetPeak,Math.abs(x));if(wetPeak>.95)for(let i=0;i<n;i++)wet[i]*=.95/wetPeak;
  progress(.95);
  return {mix:encodeWav(mix,outRate),wet:encodeWav([wet],outRate),manifest:{bpm,bars,style,duration:n/outRate,sourceDuration:duration,slices:slices.length,placements,tunedSamples:tuned,scale:['tune','low','melody'].includes(style)?'F minor':null,melodyMIDI:style==='melody'?cfg.melody:null,octaveLayer:style==='low'?-12:null,beatRMS,method:['tune','low','melody'].includes(style)?'YIN + TD-PSOLA + WSOLA':'pause slicing + WSOLA + saturation',peak:peak*gain,sampleRate:outRate}};
}
