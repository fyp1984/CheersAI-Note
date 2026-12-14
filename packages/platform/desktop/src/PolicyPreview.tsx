import { memo } from "react";
import { Marked } from "marked";
import "./reading-preview.css";

// Local previews never load embedded media or execute HTML from a note.
const markdown = new Marked({
  renderer: {
    html: () => "",
    image: ({text}) => text.replaceAll("&","&amp;").replaceAll("<","&lt;"),
    link(token) {
      return /^(https?:\/\/|mailto:|#)/i.test(token.href)
        ? false : this.parser.parseInline(token.tokens);
    },
  },
});

export const MarkdownPreview = memo(function MarkdownPreview({text}:{text:string}) {
  return <div className="markdown-body" dangerouslySetInnerHTML={{
    __html: markdown.parse(text,{async:false}),
  }}/>;
});

export function PolicyPreview({text}:{text:string}) {
  return <article className="privacy-full policy-preview" tabIndex={0}>
    <MarkdownPreview text={text.replace(/^\s*#\s+(?:隐私政策|Privacy Policy)\s*$/im,"").trim()}/>
  </article>;
}

export const InlineMarkdown = memo(function InlineMarkdown({text}:{text:string}) {
  return <span dangerouslySetInnerHTML={{__html:markdown.parseInline(text,{async:false})}}/>;
});
