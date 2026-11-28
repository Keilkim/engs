import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { followAppLinks } from '../native/index.js';

// In the iOS app, a link that opens the app (the review widget's) shows its page here.
// Renders nothing, and does nothing on the web.
export default function AppLinks() {
  const navigate = useNavigate();
  useEffect(() => followAppLinks(path => navigate(path)), [navigate]);
  return null;
}
