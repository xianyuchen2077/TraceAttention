'use strict';

// The renderer can select a scope, but the main process supplies its member IDs.
function displayScopes(displays){
  const ordered=[...displays].sort((a,b)=>
    (a.bounds?.x??0)-(b.bounds?.x??0) || (a.bounds?.y??0)-(b.bounds?.y??0) || a.id-b.id);
  const ids=ordered.map(d=>String(d.id));
  if(!ids.length || new Set(ids).size!==ids.length || ids.some(id=>!/^[-]?\d+$/.test(id) || id==='-1'))return [];
  const singles=ordered.map((d,i)=>({
    id:ids[i], label:(ids.length>1?(i+1)+' · ':'')+(d.label || '显示器 '+ids[i])
  }));
  if(ids.length===1)return singles;
  return [{id:'all:'+ids.join(','),label:'全部显示器（'+ids.length+' 块）',ids},...singles];
}

function matchScreens(sources,ids){
  return ids.map(id=>{
    const matches=sources.filter(s=>s.display_id!=null && String(s.display_id)===id);
    if(matches.length!==1 || !matches[0].thumbnail || matches[0].thumbnail.isEmpty())return null;
    return matches[0].thumbnail;
  });
}

// Pack one sample into one image, preserving each display's full extent. This
// keeps temporal sequences compatible with models that accept at most 4 images.
function composeScreens(nativeImage,images){
  if(images.length===1)return images[0];
  const sizes=images.map(image=>image.getSize());
  if(!sizes.length || sizes.some(s=>!(s.width>0 && s.height>0)))throw Error('Missing screen pixels');
  const gap=8,limit=1920;
  let best;
  for(let cols=1;cols<=sizes.length;cols++){
    const rows=Math.ceil(sizes.length/cols);
    const widths=Array(cols).fill(0),heights=Array(rows).fill(0);
    sizes.forEach(({width,height},i)=>{
      const col=i%cols,row=Math.floor(i/cols);
      widths[col]=Math.max(widths[col],width);
      heights[row]=Math.max(heights[row],height);
    });
    const sum=parts=>parts.reduce((a,b)=>a+b,0);
    const scale=Math.min(1,(limit-gap*(cols-1))/sum(widths),(limit-gap*(rows-1))/sum(heights));
    const area=(sum(widths)+gap*(cols-1))*(sum(heights)+gap*(rows-1));
    if(!best || scale>best.scale || (scale===best.scale && area<best.area))
      best={cols,widths,heights,scale,area};
  }
  const {cols,widths,heights,scale}=best;
  if(!(scale>0))throw Error('Display layout too large');
  const scaled=n=>Math.max(1,Math.floor(n*scale));
  function positions(parts){
    let size=-gap;
    const offsets=parts.map(part=>{const start=size+gap;size=start+scaled(part);return start;});
    return {offsets,size};
  }
  const x=positions(widths),y=positions(heights);
  const width=x.size,height=y.size;
  const bitmap=Buffer.alloc(width*height*4,Buffer.from([44,42,40,255]));
  images.forEach((image,i)=>{
    const w=scaled(sizes[i].width),h=scaled(sizes[i].height);
    const col=i%cols,row=Math.floor(i/cols);
    const left=x.offsets[col]+Math.floor((scaled(widths[col])-w)/2);
    const top=y.offsets[row]+Math.floor((scaled(heights[row])-h)/2);
    const tile=scale===1?image:image.resize({width:w,height:h,quality:'good'});
    const bytes=tile.toBitmap({scaleFactor:1});
    if(bytes.length!==w*h*4)throw Error('Unexpected screen dimensions');
    for(let line=0;line<h;line++)
      bytes.copy(bitmap,((top+line)*width+left)*4,line*w*4,(line+1)*w*4);
  });
  return nativeImage.createFromBitmap(bitmap,{width,height,scaleFactor:1});
}

function encodeFrame(image,multiple,limit){
  let jpeg=image.toJPEG(70);
  if(multiple && jpeg.length>limit){
    jpeg=image.toJPEG(52);
    if(jpeg.length>limit){
      const width=Math.max(1,Math.floor(image.getSize().width*Math.sqrt(limit/jpeg.length)*0.9));
      jpeg=image.resize({width,quality:'good'}).toJPEG(52);
    }
  }
  return jpeg.length && jpeg.length<=limit?jpeg:null;
}
module.exports={displayScopes,matchScreens,composeScreens,encodeFrame};
