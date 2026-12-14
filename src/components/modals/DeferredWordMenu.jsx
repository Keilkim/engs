import { useEffect, useState } from 'react';
import { useDismissable } from '../../hooks/useDismissable';
import { useToast } from '../feedback';

// Video and chat can open without the grammar parser. Once loaded, keep the
// menu mounted so its normal close animation and gesture handling still work.
export default function DeferredWordMenu(props) {
  const { isOpen, onClose } = props;
  const [Menu, setMenu] = useState(null);
  const toast = useToast();
  useDismissable(isOpen && !Menu, onClose);
  useEffect(() => {
    if (!isOpen || Menu) return;
    let active = true;
    import('./WordQuickMenu').then(module => {
      if (active) setMenu(() => module.default);
    }).catch(() => {
      if (!active) return;
      onClose();
      toast.show({ tone: 'error', message: '뜻과 문법을 불러오지 못했어요. 다시 눌러 주세요.' });
    });
    return () => { active = false; };
  }, [isOpen, Menu, onClose, toast]);

  if (Menu) return <Menu {...props} />;
  if (!isOpen) return null;
  return <button type="button" className="word-quick-menu-backdrop lookup-pending" onClick={onClose}>
    <span role="status">불러오는 중…</span> 취소
  </button>;
}
