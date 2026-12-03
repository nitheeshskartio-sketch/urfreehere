import { Button } from '../../../ui/Button';
import { Modal } from '../../../ui/Modal';
import { Avatar } from '../../../ui/avatar/Avatar';
import { useEngine } from '../hooks';

/** Shown once, when the admin gives me the ☕ supporter badge. */
export function SupporterThanks() {
  const e = useEngine();
  if (!e.supporterThanks || !e.profile) return null;
  const close = () => e.dismissSupporterThanks();
  return (
    <Modal
      title="Thank you ☕"
      onClose={close}
      footer={
        <div className="flex justify-end">
          <Button onClick={close}>You're welcome</Button>
        </div>
      }
    >
      <div className="flex flex-col items-center p-5 text-center sm:p-6">
        <Avatar avatar={e.profile.avatar} name={e.profile.name} seed={e.me} size={80} />
        <p className="mt-4 text-lg font-semibold">You're a Humble supporter!</p>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-ink-soft">
          Thank you for buying Humble a coffee. It keeps Humble running and free for everyone.
        </p>
        <p className="mt-3 max-w-sm text-[13px] leading-relaxed text-muted">
          From now on, people see ☕ next to your name and a soft gold ring around your picture.
        </p>
      </div>
    </Modal>
  );
}
