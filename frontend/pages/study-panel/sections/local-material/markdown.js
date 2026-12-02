(function (root) {
  'use strict';

  const escape = value => value.replace(/[&<>"']/g, char =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[char]);
  const fence = /^\s*([~\x60]{3,})(?:[\w+-]*)\s*$/;
  const tableRule = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
  const heading = /^(#{1,6})[ \t]+(.+?)\s*#*\s*$/;
  const list = /^\s*(?:([+-]|\*)|(\d{1,9})[.)])\s+(.+)$/;
  const quote = /^\s*>\s?(.*)$/;
  const divider = /^\s*(?:-{3,}|_{3,}|\*{3,})\s*$/;

  function inline(value) {
    if (value.length>8192) return escape(value);
    const spans = /\x60([^\x60]+)\x60|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*|_([^_]+)_|(!?)\[([^\]]+)\]\([^)]+\)/g;
    let result = '', used = 0;
    for (const item of value.matchAll(spans)) {
      result += escape(value.slice(used,item.index));
      if (item[1]) result += '<code>'+escape(item[1])+'</code>';
      else if (item[2]||item[3]) result += '<strong>'+escape(item[2]||item[3])+'</strong>';
      else if (item[4]||item[5]) result += '<em>'+escape(item[4]||item[5])+'</em>';
      else result += escape(item[6]?'[图片：'+item[7]+']':item[7]);
      used = item.index+item[0].length;
    }
    return result+escape(value.slice(used));
  }
  function cells(line) {
    return line.trim().replace(/^\||\|$/g,'').split('|').map(cell=>cell.trim());
  }
  function renderMarkdown(source) {
    const result = [];
    const lines = source.replace(/^\uFEFF/,'').split(/\r\n?|\n/);
    for (let i=0;i<lines.length;) {
      const line=lines[i++];
      if (!line.trim()) continue;
      const marker=fence.exec(line);
      if (marker&&/^(?:~+|\x60+)$/.test(marker[1])) {
        const code=[];
        while(i<lines.length) {
          const end=lines[i].trim();
          if (end.length>=marker[1].length&&end.split('').every(char=>char===marker[1][0])) {i++;break;}
          code.push(lines[i++]);
        }
        result.push('<pre><code>'+escape(code.join('\n'))+'</code></pre>');
        continue;
      }
      const title=heading.exec(line);
      if(title) {
        const tag='h'+title[1].length;
        result.push('<'+tag+'>'+inline(title[2])+'</'+tag+'>');
        continue;
      }
      const item=list.exec(line);
      if(item) {
        const numbered=!!item[2], tag=numbered?'ol':'ul';
        const items=[item[3]];
        for(let next;(next=list.exec(lines[i]||''))&&!!next[2]===numbered;i++) items.push(next[3]);
        result.push('<'+tag+'>'+items.map(text=>'<li>'+inline(text)+'</li>').join('')+'</'+tag+'>');
        continue;
      }
      const quoted=quote.exec(line);
      if(quoted) {
        const linesInQuote=[quoted[1]];
        for(let next;(next=quote.exec(lines[i]||''));i++) linesInQuote.push(next[1]);
        result.push('<blockquote>'+linesInQuote.map(inline).join('<br>')+'</blockquote>');
        continue;
      }
      if(line.includes('|')&&tableRule.test(lines[i]||'')) {
        i++;
        const row=(value,tag)=>'<tr>'+cells(value).map(cell=>'<'+tag+'>'+inline(cell)+'</'+tag+'>').join('')+'</tr>';
        const rows=[];
        while(i<lines.length&&lines[i].includes('|')) rows.push(row(lines[i++],'td'));
        result.push('<table><thead>'+row(line,'th')+'</thead><tbody>'+rows.join('')+'</tbody></table>');
        continue;
      }
      if(divider.test(line)) {result.push('<hr>');continue;}
      const paragraph=[line];
      while(i<lines.length&&lines[i].trim()&&![heading,fence,quote,list,divider].some(rule=>rule.test(lines[i]))&&
        !(lines[i].includes('|')&&tableRule.test(lines[i+1]||''))) paragraph.push(lines[i++]);
      result.push('<p>'+paragraph.map(inline).join(' ')+'</p>');
    }
    return result.join('\n');
  }

  if(typeof module==='object') module.exports={renderMarkdown};
  else root.TraceAttentionMarkdown={renderMarkdown};
})(globalThis);
