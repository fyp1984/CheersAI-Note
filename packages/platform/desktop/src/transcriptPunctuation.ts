// ASR partials are whole hypotheses. Always start from the supplied text,
// inserting marks only, never trimming, rewriting or splitting source rows.
const han = /\p{Script=Han}/u;
const cue = /接下来|除此之外|另一方面|总的来说|换句话说|第[一二三四五六七八九十]点|然后|但是|不过|所以|因此|另外|最后|首先|其次|同时|如果|因为|我们|大家|咱们|他们|这个时候/g;
const transition = /^(接下来|除此之外|另一方面|总的来说|第[一二三四五六七八九十]点|最后|首先|其次)/;
const subject = /^(我们|大家|咱们|他们)/;
const number = /[零〇一二三四五六七八九十百千万亿两]/;
const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("zh", {granularity:"word"}) : undefined;

export function continues(left:string, right:string) {
  return /[把被和与及或向从跟让给对将在为还也很更最就都要到比按如每第这那没不]$/.test(left)
    || /(这么|那么|这些|那些|怎么)$/.test(left)
    || /^(的|了|着|过|吗|呢|么|以及|的话|起来|完成后)/.test(right)
    || (number.test(left.slice(-1)) && /^[零〇一二三四五六七八九十百千万亿两年月日号点分秒个次元天周]/.test(right));
}

export function questionEnd(text:string) {
  return /(?:吗|呢|是不是|对不对|好不好|行不行|可以么|好吗)$/.test(text);
}

export function punctuate(text:string, words?:readonly {text:string}[]) {
  if (text.length < 10 || !han.test(text) || /^\s*待问[:：]/.test(text)) return text;
  // Late alignment may provide a multi-character word across a proposed cut.
  const inside = new Set<number>();
  let cursor=0;
  for(const word of words??[]){
    const at=text.indexOf(word.text,cursor);
    if(at<0 || !word.text) return text;
    cursor=at+word.text.length;
    for(let i=at+1;i<cursor;i++)inside.add(i);
  }

  const parts:string[]=[];
  let copied=0;
  // Restrict guesses to continuous Chinese speech. Preserve identifiers,
  // decimal points, timestamps, existing punctuation and mixed-script tokens.
  for(const run of text.matchAll(/\p{Script=Han}{10,}/gu)){
    const value=run[0], start=run.index!;
    let from=0;
    const insert=(at:number, mark:string)=>{
      parts.push(text.slice(copied,start+at),mark);
      copied=start+at;
      from=at;
    };
    const safe=(at:number)=>!inside.has(start+at)
      && !continues(value.slice(at-3,at),value.slice(at,at+4));
    // A long clause with no discourse marker gets a soft break at a word
    // boundary. Keep the segmentation window bounded for very long streams.
    const shorten=(end:number)=>{
      while(segmenter && end-from>40){
        let best=0, score=-Infinity;
        for(const word of segmenter.segment(value.slice(from,from+40))){
          const i=word.index;
          if(i<14 || i>30 || !safe(from+i))continue;
          const before=value.slice(from+i-2,from+i);
          if(/[的地得一二三四五六七八九十两]$/.test(before))continue;
          const weight=(/[完后时前]$/.test(before)?10:0)
            + (/^(各|需要|可以|已经|现在|明天|今天|希望|还有|并且|同时|再|也)/.test(word.segment)?10:0)
            - Math.abs(i-22);
          if(weight>score){best=i;score=weight;}
        }
        if(!best)break;
        insert(from+best,"，");
      }
    };
    for(const match of value.matchAll(cue)){
      const at=match.index!, token=match[0];
      if(at-from<(subject.test(token)?10:6) || value.length-at<token.length+2 || !safe(at))continue;
      const left=value.slice(Math.max(from,at-4),at);
      if(/[的地得]$/.test(left) || /(?:告诉|通知|提醒|希望|需要|觉得|认为|知道|关于|包括|帮助|这是|就是|还有|为了)$/.test(left))continue;
      if(transition.test(token) && /^(的|一个|一次|一项|一步|一段|一轮)/.test(value.slice(at+token.length,at+token.length+2)))continue;
      if(token==="所以" && left.endsWith("之"))continue;
      shorten(at);
      insert(at,questionEnd(left)?"？":transition.test(token)?"。":"，");
    }
    shorten(value.length);
  }
  return copied ? parts.join("")+text.slice(copied) : text;
}
