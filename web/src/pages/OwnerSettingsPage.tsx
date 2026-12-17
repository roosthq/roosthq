import { SettingsSection } from '../Collapsible';
import OwnerFamiliesPanel from '../OwnerFamiliesPanel';
import HolidaysPanel from '../HolidaysPanel';
import UpdatesPanel from '../UpdatesPanel';
import LearningQuestionsPanel from '../LearningQuestionsPanel';
import IconsTab from './IconsTab';

// Everything here applies to the WHOLE install, not one family: creating
// families, the shared holiday calendar, app updates, the shared Learning
// question bank, and the default icon set every family inherits. It used to
// be an "Instance" tab inside Family Settings, which made a page that is
// about one household also carry controls that touch all of them. The route
// is owner-only (App.tsx); the server enforces the same on every call, so
// hiding the link is a convenience, not the gate.
export default function OwnerSettingsPage() {
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-lg font-semibold">Owner Settings</h2>
        <p className="mt-1 text-sm text-slate-500">Controls for the whole install, across every family on it. Only the owner sees this page.</p>
      </div>

      <div className="space-y-4">
        <SettingsSection
          id="families"
          title="Families"
          hint="Create families and move people"
          help="Create families, move members between them, invite someone directly into one, or ghost as any account."
          defaultOpen
        >
          <OwnerFamiliesPanel />
        </SettingsSection>
        <SettingsSection
          id="updates"
          title="App updates"
          hint="Check for, install, or roll back an update"
        >
          <UpdatesPanel />
        </SettingsSection>
        <SettingsSection
          id="holidays"
          title="Holidays"
          hint="The shared Holidays calendar"
          help="The global Holidays calendar every family can add to their own list. Only you can edit it."
        >
          <HolidaysPanel />
        </SettingsSection>
        <SettingsSection
          id="questions"
          title="Learning question bank"
          hint="The shared questions behind every family's Learning games"
          help="Every family plays from this one bank. Add your own or edit what's there."
        >
          <LearningQuestionsPanel />
        </SettingsSection>
        <SettingsSection
          id="icons"
          title="Default icons"
          hint="The icon set every family starts with"
          help="Sets the default every family inherits unless it has picked its own under Family Settings > Icons."
        >
          <IconsTab scope="platform" />
        </SettingsSection>
      </div>
    </div>
  );
}
