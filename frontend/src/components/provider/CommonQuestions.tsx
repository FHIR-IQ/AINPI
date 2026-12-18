import type { ProviderProfile } from '@/lib/provider-profile';
import type { ProfileView } from '@/lib/provider-view';
import { commonQuestions } from '@/lib/profile-questions';
import { Section } from './ProfileSections';

export default function CommonQuestions({ profile, view }: { profile: ProviderProfile; view: ProfileView }) {
  return (
    <Section id="questions-title" title="Common questions">
      <dl className="divide-y divide-gray-200">
        {commonQuestions(profile, view).map(({ q, a }) => (
          <div key={q} className="py-3">
            <dt className="text-sm font-semibold text-gray-900">{q}</dt>
            <dd className="mt-1 text-sm text-gray-800">{a}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
