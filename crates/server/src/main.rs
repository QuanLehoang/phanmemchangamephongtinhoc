use axum::{body::{Body, Bytes}, extract::{DefaultBodyLimit, Path, Request, State}, http::{header, HeaderMap, HeaderValue, Method, StatusCode}, middleware::{self, Next}, response::{IntoResponse, Response}, routing::{delete, get, post, put}, Extension, Json, Router};
use sac_core::{AgentApplicationSnapshot, AgentDownloadReport, AgentEventInput, AgentHeartbeat, AgentDecisionAck, ApplicationPolicyInput, ApplicationRequestDecisionInput, ApplicationRequestInput, AuthUser, ComputerInput, ComputerRoomUpdate, Credentials, DeviceEnrollmentInput, DownloadDecisionInput, Registration, RoomInput, ScreenControlCommand, ScreenSessionDecision, ScreenSessionInput, UserRole};
use sqlx::SqlitePool;
use std::{collections::HashMap, env, net::SocketAddr, sync::{OnceLock, RwLock}};
use tower_http::{cors::CorsLayer, trace::TraceLayer};
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt().with_env_filter(env::var("RUST_LOG").unwrap_or_else(|_|"sac_server=info,tower_http=info".into())).init();
    let url=env::var("SAC_DATABASE_URL").unwrap_or_else(|_|"sqlite://data/sac.db".into());
    if let Some(path)=url.strip_prefix("sqlite://") { if let Some(parent)=std::path::Path::new(path).parent(){std::fs::create_dir_all(parent)?;} }
    let pool=sac_database::connect(&url).await?;
    let cors=CorsLayer::new().allow_origin([
        HeaderValue::from_static("http://localhost:5173"),
        HeaderValue::from_static("http://127.0.0.1:5173"),
        HeaderValue::from_static("http://tauri.localhost"),
        HeaderValue::from_static("tauri://localhost"),
    ]).allow_methods([Method::GET,Method::POST,Method::PUT,Method::DELETE]).allow_headers([header::CONTENT_TYPE,header::AUTHORIZATION]);
    let secured=Router::new()
        .route("/api/dashboard",get(get_dashboard)).route("/api/computers",get(get_computers).post(create_computer))
        .route("/api/computers/{id}",get(get_computer).delete(remove_computer))
        .route("/api/computers/{id}/room",put(update_computer_room))
        .route("/api/rooms",get(get_rooms).post(create_room)).route("/api/rooms/{id}",delete(remove_room))
        .route("/api/rooms/{id}/join-code",post(rotate_room_join_code))
        .route("/api/download-requests",get(list_download_requests))
        .route("/api/download-requests/{id}/decision",post(decide_download_request))
        .route("/api/applications",get(list_applications))
        .route("/api/application-requests",get(list_application_requests).post(create_application_request))
        .route("/api/application-requests/{id}/decision",post(decide_application_request))
        .route("/api/application-policies",get(list_application_policies).post(create_application_policy))
        .route("/api/application-policies/{id}",put(update_application_policy).delete(delete_application_policy))
        .route("/api/device-events",get(list_device_events))
        .route("/api/device-events/{id}/acknowledge",post(acknowledge_device_event))
        .route("/api/screens/sessions",get(list_screen_sessions).post(create_screen_session))
        .route("/api/screens/sessions/{id}",delete(end_screen_session))
        .route("/api/screens/{computer_id}/frame",get(get_screen_frame))
        .route("/api/screens/sessions/{id}/control",post(send_screen_control))
        .route("/api/detected-games",get(list_detected_games))
        .route("/api/computers/{id}/agent-token",post(issue_agent_token))
        .route("/api/computers/{id}/student-token",post(issue_student_token))
        .route("/api/computers/{id}/device-code",post(issue_device_code))
        .route("/api/devices/setup",post(provision_device))
        .route("/api/devices/enroll",post(enroll_with_code))
        .route("/api/enroll",post(enroll_device))
        .route("/api/auth/me",get(current_user)).route("/api/auth/logout",post(logout))
        .route_layer(middleware::from_fn_with_state(pool.clone(),require_auth));
    let agent=Router::new()
        .route("/api/agent/heartbeat",post(agent_heartbeat))
        .route("/api/agent/downloads",post(agent_download))
        .route("/api/agent/events",post(agent_event))
        .route("/api/agent/applications",post(agent_applications))
        .route("/api/agent/policies",get(agent_application_policies))
        .route("/api/agent/decisions",get(agent_decisions))
        .route("/api/agent/decision-ack",post(agent_decision_ack))
        .route_layer(middleware::from_fn_with_state(pool.clone(),require_agent));
    let screen_agent=Router::new()
        .route("/api/screen-client/sessions",get(agent_screen_sessions))
        .route("/api/screen-client/decision",post(agent_screen_decision))
        .route("/api/screen-client/{session_id}/frame",post(agent_screen_frame))
        .route("/api/screen-client/{session_id}/commands",get(agent_screen_commands))
        .route_layer(middleware::from_fn_with_state(pool.clone(),require_screen_client));
    let student=Router::new()
        .route("/api/student/me",get(student_me))
        .route("/api/student/game-alerts",get(student_game_alerts))
        .route_layer(middleware::from_fn_with_state(pool.clone(),require_student_client));
    let app=Router::new()
        .route("/api/health",get(||async {Json(serde_json::json!({"status":"ok","service":"school-app-control"}))}))
        .route("/api/auth/login",post(login)).route("/api/auth/register",post(register))
        .route("/api/student/login",post(student_login))
        .merge(secured).merge(agent).merge(screen_agent).merge(student).with_state(pool.clone()).layer(DefaultBodyLimit::max(800*1024)).layer(cors).layer(TraceLayer::new_for_http());
    let addr:SocketAddr=env::var("SAC_LISTEN").unwrap_or_else(|_|"127.0.0.1:8787".into()).parse()?;
    let discovery_pool=pool.clone();
    let api_port=addr.port();
    let discovery_enabled=!addr.ip().is_loopback();
    tokio::spawn(async move { run_lan_discovery(discovery_pool,api_port,discovery_enabled).await });
    let listener=tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(%addr,"School App Control API listening");
    axum::serve(listener,app).with_graceful_shutdown(async{let _=tokio::signal::ctrl_c().await;}).await?;
    Ok(())
}
async fn run_lan_discovery(pool:SqlitePool,api_port:u16,enabled:bool){
    if !enabled{return}
    let socket=match tokio::net::UdpSocket::bind("0.0.0.0:8788").await{Ok(value)=>value,Err(error)=>{tracing::warn!(%error,"LAN discovery could not bind UDP port 8788");return}};
    let mut buffer=[0u8;128];
    loop{
        let (length,peer)=match socket.recv_from(&mut buffer).await{Ok(value)=>value,Err(error)=>{tracing::warn!(%error,"LAN discovery receive failed");continue}};
        if !is_private_lan_peer(peer.ip()){continue}
        let Ok(message)=std::str::from_utf8(&buffer[..length]) else {continue};
        let Some(suffix)=message.strip_prefix("THCSKL_DISCOVER_V1") else {continue};
        let room_code=suffix.trim();
        if !room_code.is_empty() && !sac_database::room_code_exists(&pool,room_code).await.unwrap_or(false){continue}
        let Ok(route)=std::net::UdpSocket::bind("0.0.0.0:0") else {continue};
        if route.connect(peer).is_err(){continue}
        let Ok(local)=route.local_addr() else {continue};
        let std::net::IpAddr::V4(ip)=local.ip() else {continue};
        if !ip.is_private()&&!ip.is_loopback(){continue}
        let response=format!("THCSKL_SERVER_V1|http://{ip}:{api_port}");
        let _=socket.send_to(response.as_bytes(),peer).await;
    }
}
fn is_private_lan_peer(ip:std::net::IpAddr)->bool{match ip{std::net::IpAddr::V4(v4)=>v4.is_private()||v4.is_loopback(),std::net::IpAddr::V6(v6)=>v6.is_loopback()||v6.is_unique_local()}}
async fn get_dashboard(State(pool):State<SqlitePool>)->Result<Json<sac_core::DashboardSummary>,ApiError>{Ok(Json(sac_database::dashboard(&pool).await?))}
async fn get_computers(State(pool):State<SqlitePool>)->Result<Json<Vec<sac_core::Computer>>,ApiError>{Ok(Json(sac_database::list_computers(&pool).await?))}
async fn get_computer(State(pool):State<SqlitePool>,Path(id):Path<String>)->Result<Json<sac_core::Computer>,ApiError>{match sac_database::get_computer(&pool,&id).await{Ok(pc)=>Ok(Json(pc)),Err(e) if e.to_string()=="computer not found"=>Err(ApiError::NotFound),Err(e)=>Err(ApiError::Database(e))}}
async fn create_computer(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Json(input):Json<ComputerInput>)->Result<(StatusCode,Json<sac_core::Computer>),ApiError>{require_admin(&user)?;Ok((StatusCode::CREATED,Json(sac_database::add_computer(&pool,input).await?)))}
async fn remove_computer(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>)->Result<impl IntoResponse,ApiError>{require_admin(&user)?;if sac_database::delete_computer(&pool,&id).await?{Ok(StatusCode::NO_CONTENT)}else{Err(ApiError::NotFound)}}
async fn get_rooms(State(pool):State<SqlitePool>)->Result<Json<Vec<sac_core::Room>>,ApiError>{Ok(Json(sac_database::list_rooms(&pool).await?))}
async fn create_room(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Json(input):Json<RoomInput>)->Result<(StatusCode,Json<sac_core::Room>),ApiError>{require_admin(&user)?;Ok((StatusCode::CREATED,Json(sac_database::add_room(&pool,input).await?)))}
async fn rotate_room_join_code(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>)->Result<Json<serde_json::Value>,ApiError>{require_admin(&user)?;match sac_database::rotate_room_code(&pool,&id).await?{Some(join_code)=>Ok(Json(serde_json::json!({"join_code":join_code}))),None=>Err(ApiError::NotFound)}}
async fn remove_room(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>)->Result<impl IntoResponse,ApiError>{require_admin(&user)?;if sac_database::delete_room(&pool,&id).await?{Ok(StatusCode::NO_CONTENT)}else{Err(ApiError::NotFound)}}
async fn update_computer_room(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>,Json(input):Json<ComputerRoomUpdate>)->Result<Json<sac_core::Computer>,ApiError>{require_admin(&user)?;match sac_database::update_computer_room(&pool,&id,input.room.as_deref()).await{Ok(pc)=>Ok(Json(pc)),Err(e) if e.to_string()=="computer not found"=>Err(ApiError::NotFound),Err(e)=>Err(ApiError::from(e))}}
async fn login(State(pool):State<SqlitePool>,Json(input):Json<Credentials>)->Result<Json<sac_core::AuthSession>,ApiError>{sac_database::auth::authenticate(&pool,&input.username,&input.password,input.remember).await?.map(Json).ok_or(ApiError::Unauthorized)}
async fn register(State(pool):State<SqlitePool>,Json(input):Json<Registration>)->Result<(StatusCode,Json<sac_core::AuthSession>),ApiError>{Ok((StatusCode::CREATED,Json(sac_database::auth::register(&pool,input).await?)))}
async fn current_user(Extension(user):Extension<AuthUser>)->Json<AuthUser>{Json(user)}
#[derive(serde::Deserialize)]
struct StudentLoginInput { student_token:String }
#[derive(Clone)]
struct StudentIdentity { computer_id:String, hostname:String }
async fn student_login(State(pool):State<SqlitePool>,Json(input):Json<StudentLoginInput>)->Result<Json<sac_core::StudentComputer>,ApiError>{
    if input.student_token.len()!=64 || !input.student_token.bytes().all(|b|b.is_ascii_hexdigit()){return Err(ApiError::Unauthorized)}
    let Some((id,hostname))=sac_database::screen::authenticate_student_client(&pool,&input.student_token).await? else{return Err(ApiError::Unauthorized)};
    Ok(Json(sac_core::StudentComputer{id,hostname}))
}
async fn enroll_device(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Json(input):Json<DeviceEnrollmentInput>)->Result<(StatusCode,Json<sac_core::DeviceEnrollment>),ApiError>{
    require_installation_admin(&user)?;
    Ok((StatusCode::CREATED,Json(sac_database::endpoints::enroll_device(&pool,input).await?)))
}

async fn enroll_with_code(
    State(pool): State<SqlitePool>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<DeviceEnrollmentInput>,
) -> Result<(StatusCode, Json<sac_core::DeviceCodeEnrollment>), ApiError> {
    require_admin(&user)?;
    Ok((StatusCode::CREATED, Json(sac_database::endpoints::enroll_with_code(&pool, input).await?)))
}

async fn provision_device(
    State(pool): State<SqlitePool>,
    Extension(user): Extension<AuthUser>,
    Json(input): Json<sac_core::DeviceSetupInput>,
) -> Result<impl IntoResponse, ApiError> {
    require_installation_admin(&user)?;
    let tokens = sac_database::endpoints::provision_device(&pool, &input.device_code, &input.hostname, &user.id)
        .await?
        .ok_or_else(|| ApiError::Validation("Mã máy trạm không hợp lệ, đã được cấp lại hoặc thuộc máy Windows khác.".into()))?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(tokens)))
}
async fn student_me(Extension(student):Extension<StudentIdentity>)->Json<sac_core::StudentComputer>{Json(sac_core::StudentComputer{id:student.computer_id,hostname:student.hostname})}
async fn student_game_alerts(State(pool):State<SqlitePool>,Extension(student):Extension<StudentIdentity>)->Result<Json<Vec<sac_core::DeviceEvent>>,ApiError>{Ok(Json(sac_database::endpoints::list_student_game_alerts(&pool,&student.computer_id).await?))}
#[derive(Clone)]
struct AgentIdentity { computer_id:String }
#[derive(Clone)]
struct ScreenClientIdentity { computer_id:String }
#[derive(serde::Serialize)]
struct ScreenCommandEnvelope { id:String, command:ScreenControlCommand }
static SCREEN_FRAMES: OnceLock<RwLock<HashMap<String,(String,Vec<u8>,String)>>> = OnceLock::new();

async fn list_screen_sessions(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>)->Result<Json<Vec<sac_core::ScreenSession>>,ApiError>{Ok(Json(sac_database::screen::list_sessions(&pool,&user.id).await?))}
async fn create_screen_session(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Json(input):Json<ScreenSessionInput>)->Result<(StatusCode,Json<sac_core::ScreenSession>),ApiError>{let session=sac_database::screen::create_session(&pool,&input.computer_id,&user.id,&input.mode).await?;Ok((StatusCode::CREATED,Json(session)))}
async fn end_screen_session(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>)->Result<StatusCode,ApiError>{if sac_database::screen::end_session(&pool,&user.id,&id).await?{if let Some(frames)=SCREEN_FRAMES.get(){frames.write().map_err(|_|ApiError::Database(anyhow::anyhow!("screen cache poisoned")))?.remove(&id);}Ok(StatusCode::NO_CONTENT)}else{Err(ApiError::NotFound)}}
async fn get_screen_frame(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(computer_id):Path<String>)->Result<Response,ApiError>{
    let Some((session_id,_))=sac_database::screen::teacher_owns_active_session(&pool,&user.id,&computer_id).await? else{return Err(ApiError::NotFound)};
    let frames=SCREEN_FRAMES.get_or_init(||RwLock::new(HashMap::new()));
    let cache=frames.read().map_err(|_|ApiError::Database(anyhow::anyhow!("screen cache poisoned")))?;
    let Some((_,jpeg,captured))=cache.get(&session_id) else{return Err(ApiError::NotFound)};
    let fresh=chrono::DateTime::parse_from_rfc3339(captured).is_ok_and(|t|chrono::Utc::now().signed_duration_since(t.with_timezone(&chrono::Utc)).num_seconds()<10);
    if !fresh{return Err(ApiError::NotFound)}
    Response::builder().status(StatusCode::OK).header(header::CONTENT_TYPE,"image/jpeg").header(header::CACHE_CONTROL,"no-store").body(Body::from(jpeg.clone())).map_err(|e|ApiError::Database(anyhow::anyhow!(e)))
}
async fn send_screen_control(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>,Json(command):Json<ScreenControlCommand>)->Result<(StatusCode,Json<serde_json::Value>),ApiError>{let command_id=sac_database::screen::add_control_command(&pool,&user.id,&id,command).await?;Ok((StatusCode::ACCEPTED,Json(serde_json::json!({"id":command_id}))))}
async fn agent_screen_sessions(State(pool):State<SqlitePool>,Extension(agent):Extension<ScreenClientIdentity>)->Result<Json<Vec<sac_core::ScreenSession>>,ApiError>{Ok(Json(sac_database::screen::agent_sessions(&pool,&agent.computer_id).await?))}
async fn agent_screen_decision(State(pool):State<SqlitePool>,Extension(agent):Extension<ScreenClientIdentity>,Json(input):Json<ScreenSessionDecision>)->Result<StatusCode,ApiError>{sac_database::screen::decide_session(&pool,&agent.computer_id,&input.session_id,input.accepted).await?;Ok(StatusCode::NO_CONTENT)}
async fn agent_screen_frame(State(pool):State<SqlitePool>,Extension(agent):Extension<ScreenClientIdentity>,Path(session_id):Path<String>,body:Bytes)->Result<StatusCode,ApiError>{
    if !(body.len()>=4&&body.len()<=750_000&&body[..2]==[0xff,0xd8]){return Err(ApiError::Validation("Khung màn hình JPEG không hợp lệ".into()))}
    if !sac_database::screen::agent_can_stream(&pool,&agent.computer_id,&session_id).await?{return Err(ApiError::Forbidden)}
    let mut cache=SCREEN_FRAMES.get_or_init(||RwLock::new(HashMap::new())).write().map_err(|_|ApiError::Database(anyhow::anyhow!("screen cache poisoned")))?;
    let now=chrono::Utc::now();
    cache.retain(|_,(computer,_,captured)|computer!=&agent.computer_id&&chrono::DateTime::parse_from_rfc3339(captured).is_ok_and(|t|now.signed_duration_since(t.with_timezone(&chrono::Utc)).num_seconds()<15));
    cache.insert(session_id,(agent.computer_id,body.to_vec(),now.to_rfc3339()));
    Ok(StatusCode::NO_CONTENT)
}
async fn agent_screen_commands(State(pool):State<SqlitePool>,Extension(agent):Extension<ScreenClientIdentity>,Path(session_id):Path<String>)->Result<Json<Vec<ScreenCommandEnvelope>>,ApiError>{let rows=sac_database::screen::take_control_commands(&pool,&agent.computer_id,&session_id).await?;Ok(Json(rows.into_iter().map(|(id,command)|ScreenCommandEnvelope{id,command}).collect()))}
async fn issue_agent_token(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>)->Result<Json<serde_json::Value>,ApiError>{require_installation_admin(&user)?;let (agent_token,screen_token)=sac_database::endpoints::issue_token(&pool,&id,&user.id).await?;Ok(Json(serde_json::json!({"token":agent_token,"screen_token":screen_token}))) }
async fn issue_student_token(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>)->Result<Json<serde_json::Value>,ApiError>{require_admin(&user)?;let token=sac_database::endpoints::issue_student_token(&pool,&id,&user.id).await?;Ok(Json(serde_json::json!({"student_token":token}))) }
async fn issue_device_code(
    State(pool): State<SqlitePool>,
    Extension(user): Extension<AuthUser>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ApiError> {
    require_admin(&user)?;
    let device_code = sac_database::endpoints::issue_student_token(&pool, &id, &user.id).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(serde_json::json!({ "device_code": device_code }))))
}
async fn list_download_requests(State(pool):State<SqlitePool>)->Result<Json<Vec<sac_core::DownloadRequest>>,ApiError>{Ok(Json(sac_database::endpoints::list_downloads(&pool).await?))}
async fn decide_download_request(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>,Json(input):Json<DownloadDecisionInput>)->Result<StatusCode,ApiError>{require_admin(&user)?;sac_database::endpoints::decide_download(&pool,&id,&input.decision,&user.id).await?;Ok(StatusCode::NO_CONTENT)}
async fn list_applications(State(pool):State<SqlitePool>)->Result<Json<Vec<sac_core::InstalledApplication>>,ApiError>{Ok(Json(sac_database::endpoints::list_applications(&pool).await?))}
async fn list_detected_games(State(pool):State<SqlitePool>)->Result<Json<Vec<sac_core::DetectedGame>>,ApiError>{Ok(Json(sac_database::endpoints::list_detected_games(&pool).await?))}
async fn list_application_requests(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>)->Result<Json<Vec<sac_core::ApplicationRequest>>,ApiError>{Ok(Json(sac_database::endpoints::list_application_requests(&pool,&user.id,&user.role).await?))}
async fn create_application_request(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Json(input):Json<ApplicationRequestInput>)->Result<(StatusCode,Json<sac_core::ApplicationRequest>),ApiError>{Ok((StatusCode::CREATED,Json(sac_database::endpoints::create_application_request(&pool,input,&user.id).await?)))}
async fn decide_application_request(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>,Json(input):Json<ApplicationRequestDecisionInput>)->Result<StatusCode,ApiError>{require_admin(&user)?;sac_database::endpoints::decide_application_request(&pool,&id,&input.decision,input.review_note.as_deref(),&user.id).await?;Ok(StatusCode::NO_CONTENT)}
async fn list_application_policies(State(pool):State<SqlitePool>)->Result<Json<Vec<sac_core::ApplicationPolicy>>,ApiError>{Ok(Json(sac_database::endpoints::list_application_policies(&pool).await?))}
async fn create_application_policy(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Json(input):Json<ApplicationPolicyInput>)->Result<(StatusCode,Json<sac_core::ApplicationPolicy>),ApiError>{require_admin(&user)?;Ok((StatusCode::CREATED,Json(sac_database::endpoints::create_application_policy(&pool,input,&user.id).await?)))}
async fn update_application_policy(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>,Json(input):Json<ApplicationPolicyInput>)->Result<Json<sac_core::ApplicationPolicy>,ApiError>{require_admin(&user)?;Ok(Json(sac_database::endpoints::update_application_policy(&pool,&id,input,&user.id).await?))}
async fn delete_application_policy(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<String>)->Result<StatusCode,ApiError>{require_admin(&user)?;if sac_database::endpoints::delete_application_policy(&pool,&id,&user.id).await?{Ok(StatusCode::NO_CONTENT)}else{Err(ApiError::NotFound)}}
async fn list_device_events(State(pool):State<SqlitePool>)->Result<Json<Vec<sac_core::DeviceEvent>>,ApiError>{Ok(Json(sac_database::endpoints::list_events(&pool).await?))}
async fn acknowledge_device_event(State(pool):State<SqlitePool>,Extension(user):Extension<AuthUser>,Path(id):Path<i64>)->Result<StatusCode,ApiError>{require_admin(&user)?;if sac_database::endpoints::acknowledge_event(&pool,id,&user.id).await?{Ok(StatusCode::NO_CONTENT)}else{Err(ApiError::Conflict("Cảnh báo đã được xử lý hoặc không tồn tại".into()))}}
async fn agent_heartbeat(State(pool):State<SqlitePool>,Extension(agent):Extension<AgentIdentity>,Json(input):Json<AgentHeartbeat>)->Result<StatusCode,ApiError>{sac_database::endpoints::heartbeat(&pool,&agent.computer_id,input).await?;Ok(StatusCode::NO_CONTENT)}
async fn agent_download(State(pool):State<SqlitePool>,Extension(agent):Extension<AgentIdentity>,Json(input):Json<AgentDownloadReport>)->Result<StatusCode,ApiError>{sac_database::endpoints::record_download(&pool,&agent.computer_id,input).await?;Ok(StatusCode::NO_CONTENT)}
async fn agent_event(State(pool):State<SqlitePool>,Extension(agent):Extension<AgentIdentity>,Json(input):Json<AgentEventInput>)->Result<StatusCode,ApiError>{sac_database::endpoints::record_event(&pool,&agent.computer_id,input).await?;Ok(StatusCode::NO_CONTENT)}
async fn agent_applications(State(pool):State<SqlitePool>,Extension(agent):Extension<AgentIdentity>,Json(input):Json<AgentApplicationSnapshot>)->Result<StatusCode,ApiError>{sac_database::endpoints::sync_applications(&pool,&agent.computer_id,input.apps).await?;Ok(StatusCode::NO_CONTENT)}
async fn agent_application_policies(State(pool):State<SqlitePool>,Extension(agent):Extension<AgentIdentity>)->Result<Json<Vec<sac_core::AgentApplicationPolicy>>,ApiError>{Ok(Json(sac_database::endpoints::agent_application_policies(&pool,&agent.computer_id).await?))}
async fn agent_decisions(State(pool):State<SqlitePool>,Extension(agent):Extension<AgentIdentity>)->Result<Json<Vec<sac_core::AgentDecision>>,ApiError>{Ok(Json(sac_database::endpoints::pending_decisions(&pool,&agent.computer_id).await?))}
async fn agent_decision_ack(State(pool):State<SqlitePool>,Extension(agent):Extension<AgentIdentity>,Json(input):Json<AgentDecisionAck>)->Result<StatusCode,ApiError>{if sac_database::endpoints::acknowledge_decision(&pool,&agent.computer_id,&input.id,input.applied).await?{Ok(StatusCode::NO_CONTENT)}else{Err(ApiError::Conflict("Agent chưa áp dụng được quyết định".into()))}}
async fn logout(State(pool):State<SqlitePool>,headers:HeaderMap)->Result<StatusCode,ApiError>{if let Some(token)=bearer_token(&headers){sac_database::auth::revoke_session(&pool,token).await?;}Ok(StatusCode::NO_CONTENT)}
async fn require_auth(State(pool):State<SqlitePool>,mut request:Request,next:Next)->Result<Response,ApiError>{let token=bearer_token(request.headers()).ok_or(ApiError::Unauthorized)?;let user=sac_database::auth::validate_session(&pool,token).await?.ok_or(ApiError::Unauthorized)?;request.extensions_mut().insert(user);Ok(next.run(request).await)}
async fn require_agent(State(pool):State<SqlitePool>,mut request:Request,next:Next)->Result<Response,ApiError>{let token=bearer_token(request.headers()).ok_or(ApiError::Unauthorized)?;let (computer_id,_)=sac_database::endpoints::authenticate_agent(&pool,token).await?.ok_or(ApiError::Unauthorized)?;request.extensions_mut().insert(AgentIdentity{computer_id});Ok(next.run(request).await)}
async fn require_screen_client(State(pool):State<SqlitePool>,mut request:Request,next:Next)->Result<Response,ApiError>{let token=bearer_token(request.headers()).ok_or(ApiError::Unauthorized)?;let (computer_id,_)=sac_database::screen::authenticate_screen_client(&pool,token).await?.ok_or(ApiError::Unauthorized)?;request.extensions_mut().insert(ScreenClientIdentity{computer_id});Ok(next.run(request).await)}
async fn require_student_client(State(pool):State<SqlitePool>,mut request:Request,next:Next)->Result<Response,ApiError>{let token=bearer_token(request.headers()).ok_or(ApiError::Unauthorized)?;let (computer_id,hostname)=sac_database::screen::authenticate_student_client(&pool,token).await?.ok_or(ApiError::Unauthorized)?;request.extensions_mut().insert(StudentIdentity{computer_id,hostname});Ok(next.run(request).await)}
fn bearer_token(headers:&HeaderMap)->Option<&str>{headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")}
fn require_admin(user:&AuthUser)->Result<(),ApiError>{if matches!(user.role,UserRole::Admin|UserRole::Teacher){Ok(())}else{Err(ApiError::Forbidden)}}
fn require_installation_admin(user: &AuthUser) -> Result<(), ApiError> {
    if user.role == UserRole::Admin { Ok(()) } else { Err(ApiError::Forbidden) }
}
enum ApiError{Database(anyhow::Error),Validation(String),Conflict(String),NotFound,Unauthorized,Forbidden}
impl From<anyhow::Error> for ApiError{fn from(e:anyhow::Error)->Self{let message=e.to_string();if message.contains("UNIQUE constraint failed: rooms.name"){Self::Conflict("Tên phòng máy đã tồn tại".into())}else if message.contains("UNIQUE constraint failed: computers.hostname"){Self::Conflict("Tên máy tính đã được đăng ký".into())}else if message.contains("UNIQUE constraint failed: users.username"){Self::Conflict("Tên tài khoản đã được sử dụng".into())}else if message.contains("already been processed")||message.contains("đã được xử lý")||message.contains("được xử lý")||message.contains("hết hạn")||message.contains("computer has an active screen session")||message.starts_with("Máy đang có phiên chia sẻ")||message.contains("computer not found")||message.contains("download request not found")||message.contains("application request not found")||message.contains("application policy not found"){Self::Conflict(message)}else if message.starts_with("hostname must")||message.starts_with("Tên phòng")||message.starts_with("Mã phòng")||message.starts_with("Tên máy")||message.starts_with("Phòng máy không tồn tại")||message.starts_with("Máy tính không tồn tại")||message.starts_with("Tên tài khoản")||message.starts_with("Mật khẩu tài khoản")||message.starts_with("Tên ứng dụng")||message.starts_with("Lý do yêu cầu")||message.starts_with("Phiên bản")||message.starts_with("Nhà phát hành")||message.starts_with("Tên chính sách")||message.starts_with("SHA-256")||message.starts_with("Mô tả chính sách")||message.starts_with("Phạm vi")||message.starts_with("Cần tên")||message.starts_with("Hành động")||message.starts_with("Chế độ")||message.starts_with("Tọa độ")||message.starts_with("Nút chuột")||message.starts_with("Phím điều khiển")||message.starts_with("Lệnh cuộn")||message.starts_with("Quyết định")||message.starts_with("invalid ")||message.starts_with("only ")||message.starts_with("decision ")||message.starts_with("Chỉ được")||message.starts_with("Tệp này thuộc")||message.starts_with("Ứng dụng này thuộc")||message.starts_with("Quy tắc game mặc định")||message.starts_with("agent hostname")||message.starts_with("application snapshot"){Self::Validation(message)}else{Self::Database(e)}}}
impl IntoResponse for ApiError{fn into_response(self)->axum::response::Response{match self{Self::NotFound=>(StatusCode::NOT_FOUND,Json(serde_json::json!({"error":"Không tìm thấy dữ liệu"}))).into_response(),Self::Unauthorized=>(StatusCode::UNAUTHORIZED,Json(serde_json::json!({"error":"Tên đăng nhập hoặc mật khẩu không đúng, hoặc phiên đã hết hạn"}))).into_response(),Self::Forbidden=>(StatusCode::FORBIDDEN,Json(serde_json::json!({"error":"Tài khoản giáo viên không có quyền thực hiện thao tác này"}))).into_response(),Self::Conflict(message)=>(StatusCode::CONFLICT,Json(serde_json::json!({"error":message}))).into_response(),Self::Validation(message)=>(StatusCode::BAD_REQUEST,Json(serde_json::json!({"error":message}))).into_response(),Self::Database(e)=>{tracing::error!(error=%e,"request failed");(StatusCode::INTERNAL_SERVER_ERROR,Json(serde_json::json!({"error":"Lỗi máy chủ. Xem nhật ký server để biết thêm chi tiết."}))).into_response()}}}}

