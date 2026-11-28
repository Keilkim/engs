import Brand from './Brand';
import Buddy from './Buddy';
import { TranslatableText } from './translatable';

export default function AuthStory() {
  return (
    <aside className="auth-story">
      <Brand to="/login" />
      <div className="auth-story-copy">
        {/* Brand voice: decorative English that the screen does not depend on. */}
        <span className="eyebrow" lang="en">A LITTLE EVERY DAY. A WORLD OF DIFFERENCE.</span>
        <h2 lang="en">hello,<br /><span>new world.</span></h2>
        <p><TranslatableText textKey="brand.description">Turn the things you love into a language you live.</TranslatableText></p>
      </div>
      <div className="auth-art">
        <span className="hello-sticker" lang="en">say hello <span aria-hidden="true">↗</span></span>
        <Buddy className="auth-buddy" />
        <span className="art-spark art-spark-one" aria-hidden="true">✳</span>
        <span className="art-spark art-spark-two" aria-hidden="true">✦</span>
      </div>
      <div className="auth-story-footer"><span lang="en">Made for your curiosity.</span><span aria-hidden="true">✳</span></div>
    </aside>
  );
}
