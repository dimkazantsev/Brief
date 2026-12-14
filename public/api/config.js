export const QA_CONFIG = Object.freeze({
  registrationEnabled: false,
  environment: 'qa',
  release: '0.5.1',
});

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({error: 'method'});
  }
  return res.status(200).json(QA_CONFIG);
}
