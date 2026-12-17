import { useSearchParams } from 'react-router-dom';
import { familyFeatureEnabled, type FamilySettings, type Me } from '../api';
import ProfilePage from './ProfilePage';
import AwardsPage from './AwardsPage';

// /profile is People (the family list and each person's page) plus, for
// adults, Awards: the award list and the give/remove flow. Awards are about
// a person, so they live here rather than under Store.
export default function ProfilesArea({
  me,
  family,
  tokenName,
  tokenIcon,
  chorePlural,
}: {
  me: Me;
  family: FamilySettings | null;
  tokenName: string;
  tokenIcon: string;
  chorePlural: string;
}) {
  const isAdult = me.role === 'OWNER' || me.role === 'FAMILY_MANAGER' || me.role === 'ADULT';
  const awardsOn = isAdult && familyFeatureEnabled(family, 'awards');
  const [params, setParams] = useSearchParams();
  const awardsTab = awardsOn && params.get('tab') === 'awards';

  return (
    <div>
      {awardsOn && (
        <div className="mb-4 flex rounded border p-0.5 text-sm" style={{ width: 'fit-content' }}>
          <button
            onClick={() => setParams({}, { replace: true })}
            className={`rounded px-4 py-1.5 ${!awardsTab ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
          >
            People
          </button>
          <button
            onClick={() => setParams({ tab: 'awards' }, { replace: true })}
            className={`rounded px-4 py-1.5 ${awardsTab ? 'bg-slate-800 text-white' : 'hover:bg-slate-50'}`}
          >
            Awards
          </button>
        </div>
      )}
      {awardsTab ? (
        <AwardsPage tokenName={tokenName} tokenIcon={tokenIcon} />
      ) : (
        <ProfilePage me={me} tokenName={tokenName} tokenIcon={tokenIcon} chorePlural={chorePlural} />
      )}
    </div>
  );
}
