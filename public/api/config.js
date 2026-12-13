export default function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='GET')return res.status(405).json({error:'method'});
 return res.status(200).json({registrationEnabled:false,environment:'qa',release:'0.5.0'});
}
