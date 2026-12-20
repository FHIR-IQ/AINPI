import { PROFILE_DATA_ID, profileScriptText } from '@/lib/profile-export';
import type { ProviderProfile } from '@/lib/provider-profile';

/**
 * The full profile, once, as JSON the download menu reads on click. A server
 * component: the text is in the HTML and never passes through React props.
 * profileScriptText escapes every `<`, so the text cannot close the element.
 */
export default function ProfileDataScript({ profile }: { profile: ProviderProfile }) {
  return (
    <script
      type="application/json"
      id={PROFILE_DATA_ID}
      dangerouslySetInnerHTML={{ __html: profileScriptText(profile) }}
    />
  );
}
