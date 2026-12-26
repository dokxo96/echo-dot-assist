//! La TV como un dispositivo Matter: un enchufe regulable cuyo nivel es el volumen.
//!
//! Es un enchufe y no una lámpara para que "Alexa, apaga las luces" no apague la TV. Alexa no admite por
//! Matter ni bocinas ni reproductores, y solo habla con dispositivos en el puerto 5540 y el endpoint 1.
//!
//! Lo arranca la app de Android (`Sala.java`), que es quien toca la TV; aquí solo se habla Matter:
//!
//!   sala <carpeta>     la carpeta guarda el código de emparejamiento y las claves de Alexa
//!
//! Escribe por stdout, una línea cada vez:
//!   codigo 1234-567-8901   el código para la app de Alexa
//!   emparejada 0|1
//!   encender | apagar
//!   volumen 0..100
//! Lee por stdin lo que pasa en la TV (control remoto incluido):
//!   encendida 0|1
//!   volumen 0..100
//! Termina cuando se cierra stdin: si la app muere, no queda nada suelto.

use core::pin::pin;
use std::cell::Cell;
use std::io::{BufRead, Write};
use std::path::Path;
use std::time::{Duration, Instant};

use async_channel::{Receiver, Sender};
use async_io::Timer;
use rand::{Rng, RngExt};
use rs_matter::crypto::{default_crypto, Crypto};
use rs_matter::sc::pase::spake2p::{Spake2pVerifierPassword, Spake2pVerifierPasswordRef};
use rs_matter::dm::clusters::app::level_control::{self, LevelControlHooks};
use rs_matter::dm::clusters::app::on_off::{self, OnOffHooks};
use rs_matter::dm::clusters::basic_info::BasicInfoConfig;
use rs_matter::dm::clusters::decl::level_control::{
    AttributeId, CommandId, OptionsBitmap, FULL_CLUSTER as LEVEL_CONTROL_FULL_CLUSTER,
};
use rs_matter::dm::clusters::decl::on_off as on_off_cluster;
use rs_matter::dm::clusters::desc::{self, ClusterHandler as _};
use rs_matter::dm::clusters::groups::{self, ClusterHandler as _};
use rs_matter::dm::clusters::identify::{self, IdentifyHandler};
use rs_matter::dm::devices::test::{DAC_PRIVKEY, TEST_DEV_ATT, TEST_DEV_DET};
use rs_matter::dm::devices::DEV_TYPE_DIMMABLE_PLUG_IN_UNIT;
use rs_matter::dm::endpoints::ROOT_ENDPOINT_ID;
use rs_matter::dm::networks::eth::EthNetwork;
use rs_matter::dm::networks::SysNetifs;
use rs_matter::dm::{Async, Cluster, DataModel, Dataver, EmptyHandler, Endpoint, Node};
use rs_matter::error::Error;
use rs_matter::persist::{DirKvBlobStore, VENDOR_KEYS_START};
use rs_matter::stack::eth::PreexistingEthernet;
use rs_matter::stack::net::std::StdNetStack;
use rs_matter::stack::{MatterStack, Options};
use rs_matter::transport::network::mdns::builtin::BuiltinMdns;
use rs_matter::utils::futures::{select, Coalesce};
use rs_matter::utils::init::InitMaybeUninit;
use rs_matter::{clusters, devices, root_endpoint, with, BasicCommData, DevCommData, Matter};
use static_cell::StaticCell;

const BUMP: usize = 32 * 1024;
static STACK: StaticCell<MatterStack<BUMP, EthNetwork>> = StaticCell::new();

/// El fabricante y los certificados son los de pruebas de Matter: Alexa avisa de que no está certificado.
const FICHA: BasicInfoConfig<'static> = BasicInfoConfig {
    vendor_name: "Voz TV",
    product_name: "Sala",
    device_name: "Sala",
    serial_no: "voz-tv-sala",
    sw_ver: 2,
    sw_ver_str: "0.2",
    ..TEST_DEV_DET
};

const MIN: u8 = 1;
const MAX: u8 = 254;

fn a_porcentaje(nivel: u8) -> u8 {
    ((nivel as u32 * 100 + 127) / 254) as u8
}

fn a_nivel(porcentaje: u8) -> u8 {
    ((porcentaje.min(100) as u32 * 254 + 50) / 100).max(MIN as u32) as u8
}

fn decir(linea: std::fmt::Arguments) {
    let mut salida = std::io::stdout().lock();
    // Si la app ya no lee, tampoco hay stdin y el proceso termina por ahí.
    let _ = writeln!(salida, "{linea}");
    let _ = salida.flush();
}

fn main() -> Result<(), Error> {
    env_logger::init_from_env(env_logger::Env::default().default_filter_or("warn"));
    let Some(carpeta) = std::env::args_os().nth(1) else {
        eprintln!("uso: sala <carpeta>");
        std::process::exit(2);
    };
    let carpeta = Path::new(&carpeta);
    std::fs::create_dir_all(carpeta)?;

    let codigo = codigo(&carpeta.join("codigo"))?;
    decir(format_args!("codigo {}", codigo.compute_pretty_pairing_code()));

    let stack = STACK.uninit().init_with(MatterStack::init(
        &FICHA,
        DevCommData::Passcode(codigo),
        &TEST_DEV_ATT,
    ));
    let mut store = DirKvBlobStore::new(carpeta.join("matter"));
    let crypto = default_crypto(rand::rng(), DAC_PRIVKEY);
    let mut azar = crypto.rand()?;
    futures_lite::future::block_on(stack.startup(&crypto, &mut store))?;
    let kv = stack.kv(store);

    let (tv_encendida, encendida) = async_channel::unbounded();
    let (tv_volumen, volumen) = async_channel::unbounded();
    let tv = Tv {
        lista: Cell::new(false),
        volumen: Cell::new(None),
        silenciada: Cell::new(None),
        sigue_encendida: tv_encendida.clone(),
        encendida,
        volumenes: volumen,
    };
    std::thread::spawn(move || {
        for linea in std::io::stdin().lock().lines().map_while(Result::ok) {
            match linea.split_once(' ') {
                Some(("encendida", v)) => {
                    let _ = tv_encendida.try_send(v == "1");
                }
                Some(("volumen", v)) => {
                    if let Ok(v) = v.parse::<u8>() {
                        let _ = tv_volumen.try_send(v);
                    }
                }
                _ => log::warn!("no entiendo: {linea}"),
            }
        }
        std::process::exit(0);
    });

    let on_off = on_off::OnOffHandler::new(Dataver::new_rand(&mut azar), 1, VENDOR_KEYS_START + 0x10, &tv);
    let nivel = level_control::LevelControlHandler::new(
        Dataver::new_rand(&mut azar),
        1,
        VENDOR_KEYS_START + 0x11,
        &tv,
    );
    // Solo en un sentido: pedir un volumen enciende la TV, pero encenderla o apagarla no mueve el volumen
    // (acoplados del todo, Matter lo baja al mínimo antes de apagar).
    on_off.init(None);
    nivel.init(Some(&on_off));

    let matter = pin!(stack.run_eth(
        PreexistingEthernet::new(StdNetStack::new(), SysNetifs, &(), BuiltinMdns::new()),
        &crypto,
        modelo(stack.matter(), azar, &on_off, &nivel),
        kv,
        // Al quitarla de la última app vuelve a ofrecerse para emparejar.
        Options::new().comm_policy(true),
    ));

    let emparejar = pin!(async {
        let mut antes = None;
        loop {
            let ahora = stack.matter().has_fabrics();
            if antes != Some(ahora) {
                decir(format_args!("emparejada {}", ahora as u8));
                antes = Some(ahora);
            }
            // La ventana para emparejar dura 15 minutos: sin dueño, se abre otra vez.
            if !ahora && !stack.matter().comm_window_state().is_open() {
                stack.open_basic_comm_window(&crypto, &SinAvisos)?;
            }
            Timer::after(Duration::from_secs(2)).await;
        }
    });

    futures_lite::future::block_on(select(matter, emparejar).coalesce())
}

struct SinAvisos;
impl rs_matter::dm::AttrChangeNotifier for SinAvisos {
    fn notify_attr_changed(&self, _: u16, _: u32, _: u32) {}
    fn notify_cluster_changed(&self, _: u16, _: u32) {}
    fn notify_endpoint_changed(&self, _: u16) {}
    fn notify_all_changed(&self) {}
}

/// El código de esta TV: al azar la primera vez, y siempre el mismo después.
fn codigo(archivo: &Path) -> std::io::Result<BasicCommData> {
    let guardado = std::fs::read_to_string(archivo).ok().and_then(|texto| {
        let (clave, disc) = texto.trim().split_once(' ')?;
        Some((clave.parse::<u32>().ok()?, disc.parse::<u16>().ok()?))
    });
    let (clave, disc) = match guardado {
        Some((clave, disc)) if clave_valida(clave) && disc < 4096 => (clave, disc),
        _ => {
            let mut azar = rand::rng();
            let clave = loop {
                let clave = azar.random_range(1..=99_999_998u32);
                if clave_valida(clave) {
                    break clave;
                }
            };
            let disc = azar.random_range(0..4096u16);
            std::fs::write(archivo, format!("{clave} {disc}\n"))?;
            (clave, disc)
        }
    };
    Ok(BasicCommData {
        password: Spake2pVerifierPassword::new_from_ref(Spake2pVerifierPasswordRef::new(&clave.to_le_bytes())),
        discriminator: disc,
    })
}

/// Las claves que la norma prohíbe por evidentes.
fn clave_valida(clave: u32) -> bool {
    (1..=99_999_998).contains(&clave)
        && clave % 11_111_111 != 0
        && clave != 12_345_678
        && clave != 87_654_321
}

const NODO: Node<'static> = Node {
    endpoints: &[
        root_endpoint!(eth),
        Endpoint::new(
            1,
            devices!(DEV_TYPE_DIMMABLE_PLUG_IN_UNIT),
            clusters!(
                desc::DescHandler::CLUSTER,
                identify::CLUSTER,
                groups::GroupsHandler::CLUSTER,
                <Tv as OnOffHooks>::CLUSTER,
                <Tv as LevelControlHooks>::CLUSTER,
            ),
        ),
    ],
};

fn modelo<'a>(
    matter: &'a Matter<'a>,
    mut azar: impl Rng + Copy,
    on_off: &'a on_off::OnOffHandler<'a, &'a Tv, &'a Tv>,
    nivel: &'a level_control::LevelControlHandler<'a, &'a Tv, &'a Tv>,
) -> impl DataModel + 'a {
    (
        NODO,
        EmptyHandler
            .chain(
                |e, _| e == ROOT_ENDPOINT_ID,
                Async(MatterStack::<0, EthNetwork>::root_handler(matter, &(), azar)),
            )
            .chain(
                |e, c| e == 1 && c == desc::DescHandler::CLUSTER.id,
                Async(desc::DescHandler::new(Dataver::new_rand(&mut azar)).adapt()),
            )
            .chain(
                |e, c| e == 1 && c == identify::CLUSTER.id,
                Async(IdentifyHandler::new(Dataver::new_rand(&mut azar)).adapt()),
            )
            .chain(
                |e, c| e == 1 && c == groups::GroupsHandler::CLUSTER.id,
                Async(groups::GroupsHandler::new(Dataver::new_rand(&mut azar), matter).adapt()),
            )
            .chain(
                |e, c| e == 1 && c == <Tv as OnOffHooks>::CLUSTER.id,
                Async(on_off::HandlerAdaptor(on_off)),
            )
            .chain(
                |e, c| e == 1 && c == <Tv as LevelControlHooks>::CLUSTER.id,
                Async(level_control::HandlerAdaptor(nivel)),
            ),
    )
}

/// Lo que Matter le pide a la TV y lo que la TV cuenta de sí misma.
struct Tv {
    /// rs-matter aplica al arrancar el último estado guardado; no debe encender la TV ni mover el volumen.
    lista: Cell<bool>,
    /// El último volumen pedido o contado, para no repetirlo ni redondearlo dos veces.
    volumen: Cell<Option<u8>>,
    /// Cuándo se pidió volumen 0.
    silenciada: Cell<Option<Instant>>,
    /// Para corregir a rs-matter cuando da por apagada una TV que solo está sin sonido.
    sigue_encendida: Sender<bool>,
    encendida: Receiver<bool>,
    volumenes: Receiver<u8>,
}

impl LevelControlHooks for Tv {
    const MIN_LEVEL: u8 = MIN;
    const MAX_LEVEL: u8 = MAX;
    const FASTEST_RATE: u8 = 50;
    const CURRENT_LEVEL: Option<u8> = Some(MIN);
    const CLUSTER: Cluster<'static> = LEVEL_CONTROL_FULL_CLUSTER
        .with_features(level_control::Feature::LIGHTING.bits() | level_control::Feature::ON_OFF.bits())
        .with_attrs(with!(
            required;
            AttributeId::CurrentLevel
            | AttributeId::RemainingTime
            | AttributeId::MinLevel
            | AttributeId::MaxLevel
            | AttributeId::OnLevel
            | AttributeId::Options
            | AttributeId::StartUpCurrentLevel
        ))
        .with_cmds(with!(
            CommandId::MoveToLevel
                | CommandId::Move
                | CommandId::Step
                | CommandId::Stop
                | CommandId::MoveToLevelWithOnOff
                | CommandId::MoveWithOnOff
                | CommandId::StepWithOnOff
                | CommandId::StopWithOnOff
        ));
    const OPTIONS: OptionsBitmap = OptionsBitmap::empty();

    fn set_device_level(&self, nivel: u8) -> Result<Option<u8>, ()> {
        if self.lista.get() {
            let porcentaje = a_porcentaje(nivel);
            self.silenciada.set((nivel == MIN).then(Instant::now));
            if self.volumen.replace(Some(porcentaje)) != Some(porcentaje) {
                decir(format_args!("volumen {porcentaje}"));
            }
        }
        Ok(Some(nivel))
    }

    async fn run<F: Fn(level_control::OutOfBandMessage)>(&self, avisar: F) {
        self.lista.set(true);
        while let Ok(porcentaje) = self.volumenes.recv().await {
            if self.volumen.replace(Some(porcentaje)) != Some(porcentaje) {
                avisar(level_control::OutOfBandMessage::Update(a_nivel(porcentaje)));
            }
        }
        core::future::pending().await
    }
}

impl OnOffHooks for Tv {
    const CLUSTER: Cluster<'static> = on_off_cluster::FULL_CLUSTER
        .with_revision(6)
        .with_features(on_off_cluster::Feature::LIGHTING.bits())
        .with_attrs(with!(
            required;
            on_off_cluster::AttributeId::OnOff
            | on_off_cluster::AttributeId::GlobalSceneControl
            | on_off_cluster::AttributeId::OnTime
            | on_off_cluster::AttributeId::OffWaitTime
            | on_off_cluster::AttributeId::StartUpOnOff
        ))
        .with_cmds(with!(
            on_off_cluster::CommandId::Off
                | on_off_cluster::CommandId::On
                | on_off_cluster::CommandId::Toggle
                | on_off_cluster::CommandId::OffWithEffect
                | on_off_cluster::CommandId::OnWithRecallGlobalScene
                | on_off_cluster::CommandId::OnWithTimedOff
        ));

    fn set_on_off(&self, encender: bool) {
        if !self.lista.get() {
            return;
        }
        // Para Matter, llegar al nivel mínimo es apagar. En una TV, "al 0 %" es quitarle el sonido.
        let por_volumen = self.silenciada.take().is_some_and(|t| t.elapsed() < Duration::from_millis(500));
        if !encender && por_volumen {
            let _ = self.sigue_encendida.try_send(true);
            return;
        }
        decir(format_args!("{}", if encender { "encender" } else { "apagar" }));
    }

    async fn handle_off_with_effect(&self, _: on_off::EffectVariantEnum) {}

    async fn run<F: Fn(on_off::OutOfBandMessage)>(&self, avisar: F) {
        while let Ok(encendida) = self.encendida.recv().await {
            avisar(on_off::OutOfBandMessage::Update(encendida));
        }
        core::future::pending().await
    }
}

#[cfg(test)]
mod pruebas {
    use super::*;

    #[test]
    fn cada_porcentaje_vuelve_igual() {
        for p in 0..=100 {
            assert_eq!(a_porcentaje(a_nivel(p)), p);
        }
        assert_eq!((a_nivel(0), a_nivel(100)), (MIN, MAX));
    }

    #[test]
    fn claves_prohibidas() {
        for c in [0, 11_111_111, 88_888_888, 99_999_999, 12_345_678, 87_654_321] {
            assert!(!clave_valida(c));
        }
        assert!(clave_valida(20_202_021));
    }
}
