import type { ProviderProfile } from '@/lib/provider-profile';
import type { ProfileView } from '@/lib/provider-view';
import { profileSummary } from '@/lib/profile-summary';
import NoBreakDates from '@/components/NoBreakDates';

export default function ProfileSummary({ profile, view }: { profile: ProviderProfile; view: ProfileView }) {
  return (
    <div className="bg-white border border-gray-200 p-6 mb-6">
      <span className="eyebrow block mb-2">Summary</span>
      <p className="text-sm text-gray-800 measure">
        <NoBreakDates text={profileSummary(profile, view).join(' ')} />
      </p>
    </div>
  );
}
